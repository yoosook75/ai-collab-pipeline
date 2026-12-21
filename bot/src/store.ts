import { DatabaseSync } from "node:sqlite";

export type RequestState = "started" | "asking" | "pr_open" | "merged" | "deployed" | "failed";

export interface RequestRow {
  id: number;
  project: string;
  channelId: string;
  threadTs: string;
  jiraKey: string;
  issueNumber: number | null;
  prNumber: number | null;
  state: RequestState;
  createdAt: string;
}

export type ButtonKind = "merge" | "deploy";
export type ButtonState = "open" | "done" | "superseded" | "failed";

export interface ButtonRow {
  actionId: string;
  kind: ButtonKind;
  project: string;
  requestId: number | null;
  prNumber: number | null;
  sha: string;
  state: ButtonState;
  channelId: string;
  messageTs: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  thread_ts TEXT NOT NULL,
  jira_key TEXT NOT NULL,
  issue_number INTEGER,
  pr_number INTEGER,
  state TEXT NOT NULL DEFAULT 'started',
  created_at TEXT NOT NULL,
  UNIQUE (channel_id, thread_ts)
);
CREATE INDEX IF NOT EXISTS requests_jira ON requests (jira_key);
CREATE TABLE IF NOT EXISTS manager_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  manager_id INTEGER NOT NULL UNIQUE,
  channel_id TEXT NOT NULL,
  thread_ts TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open',
  first_fail_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS seen_events (
  event_key TEXT PRIMARY KEY,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS buttons (
  action_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  project TEXT NOT NULL,
  request_id INTEGER,
  pr_number INTEGER,
  sha TEXT NOT NULL,
  state TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  message_ts TEXT NOT NULL
);
`;

type Row = Record<string, unknown>;

const toRequest = (r: Row | undefined): RequestRow | undefined =>
  r && {
    id: Number(r.id),
    project: String(r.project),
    channelId: String(r.channel_id),
    threadTs: String(r.thread_ts),
    jiraKey: String(r.jira_key),
    issueNumber: r.issue_number == null ? null : Number(r.issue_number),
    prNumber: r.pr_number == null ? null : Number(r.pr_number),
    state: r.state as RequestState,
    createdAt: String(r.created_at),
  };

const toButton = (r: Row | undefined): ButtonRow | undefined =>
  r && {
    actionId: String(r.action_id),
    kind: r.kind as ButtonKind,
    project: String(r.project),
    requestId: r.request_id == null ? null : Number(r.request_id),
    prNumber: r.pr_number == null ? null : Number(r.pr_number),
    sha: String(r.sha),
    state: r.state as ButtonState,
    channelId: String(r.channel_id),
    messageTs: String(r.message_ts),
  };

export type ManagerRequestState = "open" | "closed";

export interface ManagerRequestRow {
  managerId: number;
  channelId: string;
  threadTs: string;
  state: ManagerRequestState;
  firstFailAt: string | null;
  createdAt: string;
}

const toManagerRequest = (r: Row): ManagerRequestRow => ({
  managerId: Number(r.manager_id),
  channelId: String(r.channel_id),
  threadTs: String(r.thread_ts),
  state: r.state as ManagerRequestState,
  firstFailAt: r.first_fail_at == null ? null : String(r.first_fail_at),
  createdAt: String(r.created_at),
});

export class Store {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(SCHEMA);
  }

  createRequest(r: Omit<RequestRow, "id" | "createdAt" | "issueNumber" | "prNumber" | "state">): RequestRow {
    const res = this.db
      .prepare("INSERT INTO requests (project, channel_id, thread_ts, jira_key, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(r.project, r.channelId, r.threadTs, r.jiraKey, new Date().toISOString());
    return this.requestById(Number(res.lastInsertRowid))!;
  }

  updateRequest(id: number, patch: Partial<Pick<RequestRow, "issueNumber" | "prNumber" | "state">>): void {
    const cols: Record<string, string> = { issueNumber: "issue_number", prNumber: "pr_number", state: "state" };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      this.db.prepare(`UPDATE requests SET ${cols[k]} = ? WHERE id = ?`).run(v as never, id);
    }
  }

  private requestById(id: number) {
    return toRequest(this.db.prepare("SELECT * FROM requests WHERE id = ?").get(id) as Row | undefined);
  }

  requestByThread(channelId: string, threadTs: string) {
    return toRequest(this.db.prepare("SELECT * FROM requests WHERE channel_id = ? AND thread_ts = ?").get(channelId, threadTs) as Row | undefined);
  }

  requestByIssue(project: string, issueNumber: number) {
    return toRequest(this.db.prepare("SELECT * FROM requests WHERE project = ? AND issue_number = ?").get(project, issueNumber) as Row | undefined);
  }

  requestByJiraKey(jiraKey: string) {
    return toRequest(this.db.prepare("SELECT * FROM requests WHERE jira_key = ? ORDER BY id DESC").get(jiraKey) as Row | undefined);
  }

  requestByPr(project: string, prNumber: number) {
    return toRequest(this.db.prepare("SELECT * FROM requests WHERE project = ? AND pr_number = ?").get(project, prNumber) as Row | undefined);
  }

  addButton(b: ButtonRow): void {
    this.db
      .prepare("INSERT INTO buttons (action_id, kind, project, request_id, pr_number, sha, state, channel_id, message_ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(b.actionId, b.kind, b.project, b.requestId, b.prNumber, b.sha, b.state, b.channelId, b.messageTs);
  }

  button(actionId: string) {
    return toButton(this.db.prepare("SELECT * FROM buttons WHERE action_id = ?").get(actionId) as Row | undefined);
  }

  /** open → done, atomically. Returns the row only to the one caller that won. */
  claimButton(actionId: string): ButtonRow | undefined {
    const res = this.db.prepare("UPDATE buttons SET state = 'done' WHERE action_id = ? AND state = 'open'").run(actionId);
    return Number(res.changes) === 1 ? this.button(actionId) : undefined;
  }

  setButtonState(actionId: string, state: ButtonState): void {
    this.db.prepare("UPDATE buttons SET state = ? WHERE action_id = ?").run(state, actionId);
  }

  buttonsForPr(project: string, prNumber: number, kind: ButtonKind): ButtonRow[] {
    return (this.db.prepare("SELECT * FROM buttons WHERE project = ? AND pr_number = ? AND kind = ?").all(project, prNumber, kind) as Row[]).map((r) => toButton(r)!);
  }

  openDeployButtons(project: string): ButtonRow[] {
    return (this.db.prepare("SELECT * FROM buttons WHERE project = ? AND kind = 'deploy' AND state = 'open' ORDER BY rowid").all(project) as Row[]).map((r) => toButton(r)!);
  }

  /** Open deploy buttons of the project created before `actionId` (i.e. for older main commits). */
  openDeployButtonsBefore(project: string, actionId: string): ButtonRow[] {
    return (this.db
      .prepare("SELECT * FROM buttons WHERE project = ? AND kind = 'deploy' AND state = 'open' AND rowid < (SELECT rowid FROM buttons WHERE action_id = ?) ORDER BY rowid")
      .all(project, actionId) as Row[]).map((r) => toButton(r)!);
  }

  /** An approval request the bot made in #manager, followed until it finishes. */
  addManagerRequest(managerId: number, channelId: string, threadTs: string): void {
    this.db.prepare("INSERT OR IGNORE INTO manager_requests (manager_id, channel_id, thread_ts, created_at) VALUES (?, ?, ?, ?)")
      .run(managerId, channelId, threadTs, new Date().toISOString());
  }

  openManagerRequests(): ManagerRequestRow[] {
    return (this.db.prepare("SELECT * FROM manager_requests WHERE state = 'open' ORDER BY id").all() as Row[]).map(toManagerRequest);
  }

  updateManagerRequest(managerId: number, patch: { state?: ManagerRequestState; firstFailAt?: string | null }): void {
    if (patch.state !== undefined) this.db.prepare("UPDATE manager_requests SET state = ? WHERE manager_id = ?").run(patch.state, managerId);
    if (patch.firstFailAt !== undefined) this.db.prepare("UPDATE manager_requests SET first_fail_at = ? WHERE manager_id = ?").run(patch.firstFailAt, managerId);
  }

  /** true the first time a key is seen (Slack may deliver one event twice); old keys are dropped after a day. */
  markSeen(key: string): boolean {
    const now = new Date();
    this.db.prepare("DELETE FROM seen_events WHERE at < ?").run(new Date(now.getTime() - 86_400_000).toISOString());
    return Number(this.db.prepare("INSERT OR IGNORE INTO seen_events (event_key, at) VALUES (?, ?)").run(key, now.toISOString()).changes) === 1;
  }

  close(): void {
    this.db.close();
  }
}
