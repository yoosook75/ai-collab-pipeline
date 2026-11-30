/** Jira Cloud REST v3, basic auth (email + API token). The token never appears in errors. */

const adf = (text: string) => ({
  type: "doc",
  version: 1,
  content: text.split("\n").map((line) => ({ type: "paragraph", content: line ? [{ type: "text", text: line }] : [] })),
});

export interface JiraIssue {
  key: string;
  summary: string;
  status: string;
  assigneeAccountId: string | null;
}

export class Jira {
  private auth: string;
  private issueTypeIds = new Map<string, string>();

  constructor(
    private baseUrl: string,
    email: string,
    token: string,
    private fetchFn: typeof fetch = fetch,
  ) {
    this.auth = "Basic " + Buffer.from(`${email}:${token}`).toString("base64");
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchFn(this.baseUrl + path, {
      method,
      headers: { Authorization: this.auth, Accept: "application/json", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).slice(0, 300);
      throw new Error(`Jira ${method} ${path.split("?")[0]} → ${res.status} ${text}`);
    }
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** Issue type names are localized ("Task" / "작업"), so pick by id: Task-like first, else the first non-subtask type. */
  private async taskTypeId(projectKey: string): Promise<string> {
    const cached = this.issueTypeIds.get(projectKey);
    if (cached) return cached;
    const { issueTypes } = await this.call<{ issueTypes: { id: string; name: string; subtask: boolean }[] }>(
      "GET", `/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes`,
    );
    const normal = issueTypes.filter((t) => !t.subtask);
    const pick = normal.find((t) => ["Task", "작업"].includes(t.name)) ?? normal.find((t) => !/epic|에픽/i.test(t.name)) ?? normal[0];
    if (!pick) throw new Error(`Jira ${projectKey}: 만들 수 있는 이슈 유형이 없음`);
    this.issueTypeIds.set(projectKey, pick.id);
    return pick.id;
  }

  async createIssue(projectKey: string, summary: string, description: string): Promise<string> {
    const typeId = await this.taskTypeId(projectKey);
    const r = await this.call<{ key: string }>("POST", "/rest/api/3/issue", {
      fields: { project: { key: projectKey }, summary: summary.slice(0, 250), issuetype: { id: typeId }, description: adf(description) },
    });
    return r.key;
  }

  async getIssue(key: string): Promise<JiraIssue> {
    const r = await this.call<any>("GET", `/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,status,assignee`);
    return { key: r.key, summary: r.fields.summary, status: r.fields.status?.name, assigneeAccountId: r.fields.assignee?.accountId ?? null };
  }

  /** Move only when the issue is currently in one of `from` — never undo a status a person set. */
  async transitionIfIn(key: string, from: string[], to: string): Promise<boolean> {
    const issue = await this.getIssue(key);
    if (!from.includes(issue.status)) return false;
    const { transitions } = await this.call<{ transitions: { id: string; to: { name: string } }[] }>(
      "GET", `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`,
    );
    const t = transitions.find((x) => x.to?.name === to);
    if (!t) return false;
    await this.call("POST", `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, { transition: { id: t.id } });
    return true;
  }

  async comment(key: string, text: string): Promise<void> {
    await this.call("POST", `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { body: adf(text) });
  }

  async assign(key: string, accountId: string | null): Promise<void> {
    await this.call("PUT", `/rest/api/3/issue/${encodeURIComponent(key)}/assignee`, { accountId });
  }

  issueUrl(key: string): string {
    return `${this.baseUrl}/browse/${key}`;
  }
}
