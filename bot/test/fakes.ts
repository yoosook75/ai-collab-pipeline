/** In-memory stand-ins for Slack, Jira, GitHub and the deployer, shared by the flow tests. */
import { Store } from "../src/store.ts";
import { timing } from "../src/flows/github-events.ts";

// no real waiting between GitHub index retries in tests
timing.pushRetryDelaysMs = [0, 0, 0, 0];
import type { Config, Project } from "../src/config.ts";
import type { Deps } from "../src/deps.ts";
import type { DeployOutcome } from "../src/deployer.ts";
import type { CheckSummary, PrInfo } from "../src/github.ts";

export const PROJECT: Project = {
  name: "deskora", slackChannelId: "C1", repo: "yoosook75/deskora", jiraKey: "DSK",
  deployProject: "deskora", requiredChecks: ["server-tests", "client-checks", "secret-scan"], siteUrl: "https://deskora.example/",
};
export const ME = "U_ME";
export const BOT_LOGIN = "acp-ai-bot-yoosook75[bot]";
export const SHA1 = "1".repeat(40);
export const SHA2 = "2".repeat(40);
export const SHA3 = "3".repeat(40);

export class FakeSlack {
  posts: { channel: string; threadTs: string | null; text: string; blocks?: unknown[]; ts: string }[] = [];
  updates: { channel: string; ts: string; text: string; blocks?: unknown[] }[] = [];
  ephemerals: { channel: string; user: string; text: string }[] = [];
  failPosts = 0;
  failUpdates = 0;
  private n = 100;
  async post(channel: string, threadTs: string | null, text: string, blocks?: unknown[]) {
    if (this.failPosts > 0) { this.failPosts--; throw new Error("slack rate limited"); }
    const ts = `${++this.n}.000`;
    this.posts.push({ channel, threadTs, text, blocks, ts });
    return ts;
  }
  async update(channel: string, ts: string, text: string, blocks?: unknown[]) {
    if (this.failUpdates > 0) { this.failUpdates--; throw new Error("slack rate limited"); }
    this.updates.push({ channel, ts, text, blocks });
  }
  /** blocks the message shows now (last update wins; an update without blocks shows none) */
  currentBlocks(ts: string): unknown[] | undefined {
    const u = this.updates.filter((x) => x.ts === ts).at(-1);
    return u ? u.blocks : this.posts.find((p) => p.ts === ts)?.blocks;
  }
  hasButton(ts: string) { return JSON.stringify(this.currentBlocks(ts) ?? []).includes('"type":"button"'); }
  async ephemeral(channel: string, user: string, text: string) { this.ephemerals.push({ channel, user, text }); }
  texts() { return this.posts.map((p) => p.text).join("\n"); }
}

export class FakeJira {
  issues = new Map<string, { summary: string; status: string; assignee: string | null }>();
  comments: { key: string; text: string }[] = [];
  failCreate = false;
  /** status a freshly created ticket lands in (DSK's board puts new tickets in "아이디어") */
  initialStatus = "해야 할 일";
  private n = 0;
  async createIssue(projectKey: string, summary: string, _d: string) {
    if (this.failCreate) throw new Error("Jira POST /rest/api/3/issue → 500");
    const key = `${projectKey}-${++this.n}`;
    this.issues.set(key, { summary, status: this.initialStatus, assignee: null });
    return key;
  }
  async getIssue(key: string) {
    const i = this.issues.get(key)!;
    return { key, summary: i.summary, status: i.status, assigneeAccountId: i.assignee };
  }
  async transitionIfIn(key: string, from: string[], to: string) {
    const i = this.issues.get(key);
    if (!i || !from.includes(i.status)) return false;
    i.status = to;
    return true;
  }
  async comment(key: string, text: string) { this.comments.push({ key, text }); }
  async assign(key: string, accountId: string | null) { this.issues.get(key)!.assignee = accountId; }
  issueUrl(key: string) { return `https://jira.example/browse/${key}`; }
  status(key: string) { return this.issues.get(key)?.status; }
}

export class FakeGitHub {
  issues: { repo: string; title: string; body: string; number: number }[] = [];
  comments: { repo: string; n: number; body: string }[] = [];
  dispatches: { repo: string; payload: { issue: number; instruction: string; jiraKey: string } }[] = [];
  merges: { pr: number; sha: string }[] = [];
  prs = new Map<number, PrInfo>();
  checkResult: CheckSummary = { state: "success", failed: [] };
  mergeResult: { merged: boolean; sha: string | null; message: string } = { merged: true, sha: "m".repeat(40), message: "merged" };
  mergedPrCommits = new Map<string, number[]>();
  range: number[] = [];
  private n = 0;
  async createIssue(repo: string, title: string, body: string) {
    const number = ++this.n;
    this.issues.push({ repo, title, body, number });
    return number;
  }
  async comment(repo: string, n: number, body: string) { this.comments.push({ repo, n, body }); }
  async dispatch(repo: string, payload: { issue: number; instruction: string; jiraKey: string }) { this.dispatches.push({ repo, payload }); }
  async getPr(_repo: string, pr: number) {
    const p = this.prs.get(pr);
    if (!p) throw new Error(`no pr ${pr}`);
    return p;
  }
  checksBySha = new Map<string, CheckSummary>();
  async checks(_repo: string, sha: string, _required: string[]) { return this.checksBySha.get(sha) ?? this.checkResult; }
  async merge(_repo: string, pr: number, sha: string) {
    this.merges.push({ pr, sha });
    return this.mergeResult;
  }
  /** number of isMergedPrCommit calls that answer "not found" before the real answer (GitHub index lag) */
  indexLag = 0;
  async isMergedPrCommit(_repo: string, sha: string) {
    if (this.indexLag > 0) { this.indexLag--; return { ok: false, prNumbers: [] }; }
    const prNumbers = this.mergedPrCommits.get(sha) ?? [];
    return { ok: prNumbers.length > 0, prNumbers };
  }
  async prsInRange(_repo: string, _from: string | null, _to: string) { return this.range; }
  setPr(n: number, over: Partial<PrInfo> = {}) {
    this.prs.set(n, { number: n, state: "open", merged: false, headSha: SHA1, mergeCommitSha: null, title: `DSK-1 작업`,
      htmlUrl: `https://github.com/yoosook75/deskora/pull/${n}`, headRef: "claude/DSK-1-x", body: "", ...over });
  }
}

export class FakeDeployer {
  calls: { project: string; sha: string }[] = [];
  outcome: Partial<DeployOutcome> = { result: "deployed" };
  async deploy(project: string, sha: string): Promise<DeployOutcome> {
    this.calls.push({ project, sha });
    return { sha, previous: SHA1, detail: "", result: "deployed", ...this.outcome } as DeployOutcome;
  }
}

export function makeDeps() {
  const cfg = {
    projects: [PROJECT], allowedSlackUsers: [ME], allowedJiraAccounts: ["acc-work"], jiraBaseUrl: "https://jira.example",
    jiraAiAccountId: "acc-ai", githubAppId: 1, httpPort: 0, dbPath: ":memory:", githubBotLogin: BOT_LOGIN,
    deploySsh: { host: "h", user: "u", keyPath: "k" }, secrets: {} as Config["secrets"],
  } as Config;
  const slack = new FakeSlack();
  const jira = new FakeJira();
  const github = new FakeGitHub();
  const deployer = new FakeDeployer();
  const store = new Store(":memory:");
  const deps: Deps = { cfg, store, jira, github, deployer, slack };
  return { deps, slack, jira, github, deployer, store };
}
