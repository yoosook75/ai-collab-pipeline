/** GitHub calls the bot needs, over an injected Octokit (GitHub App installation auth in production). */

// Only the slice of Octokit we use; real Octokit satisfies it structurally.
export type OctokitLike = {
  rest: {
    issues: { create: Fn; createComment: Fn };
    repos: { createDispatchEvent: Fn; listPullRequestsAssociatedWithCommit: Fn; compareCommits: Fn };
    pulls: { get: Fn; merge: Fn };
    checks: { listForRef: Fn };
  };
};
type Fn = (args: any) => Promise<{ data: any }>;

export interface CheckSummary {
  state: "success" | "failure" | "pending";
  failed: string[];
}

export interface PrInfo {
  number: number;
  state: "open" | "closed";
  merged: boolean;
  headSha: string;
  mergeCommitSha: string | null;
  title: string;
  htmlUrl: string;
  headRef: string;
  body: string;
}

const split = (repo: string) => {
  const [owner, name] = repo.split("/");
  return { owner, repo: name };
};

const BAD = new Set(["failure", "cancelled", "timed_out", "action_required", "startup_failure", "stale"]);

export class GitHub {
  constructor(private octokit: OctokitLike) {}

  async createIssue(repo: string, title: string, body: string): Promise<number> {
    const { data } = await this.octokit.rest.issues.create({ ...split(repo), title, body });
    return data.number;
  }

  async comment(repo: string, issueOrPr: number, body: string): Promise<void> {
    await this.octokit.rest.issues.createComment({ ...split(repo), issue_number: issueOrPr, body });
  }

  async dispatch(repo: string, payload: { issue: number; instruction: string; jiraKey: string }): Promise<void> {
    await this.octokit.rest.repos.createDispatchEvent({ ...split(repo), event_type: "slack-request", client_payload: payload });
  }

  async getPr(repo: string, pr: number): Promise<PrInfo> {
    const { data } = await this.octokit.rest.pulls.get({ ...split(repo), pull_number: pr });
    return {
      number: data.number,
      state: data.state,
      merged: Boolean(data.merged),
      headSha: data.head?.sha,
      mergeCommitSha: data.merge_commit_sha ?? null,
      title: data.title,
      htmlUrl: data.html_url,
      headRef: data.head?.ref,
      body: data.body ?? "",
    };
  }

  /** success only when every required check's newest run completed successfully. */
  async checks(repo: string, sha: string, required: string[]): Promise<CheckSummary> {
    const { data } = await this.octokit.rest.checks.listForRef({ ...split(repo), ref: sha, per_page: 100 });
    const newest = new Map<string, { id: number; status: string; conclusion: string | null }>();
    for (const r of data.check_runs ?? []) {
      const prev = newest.get(r.name);
      if (!prev || r.id > prev.id) newest.set(r.name, r);
    }
    const failed = required.filter((n) => {
      const r = newest.get(n);
      return r?.status === "completed" && BAD.has(String(r.conclusion));
    });
    if (failed.length) return { state: "failure", failed };
    const allOk = required.every((n) => newest.get(n)?.status === "completed" && newest.get(n)?.conclusion === "success");
    return { state: allOk ? "success" : "pending", failed: [] };
  }

  async merge(repo: string, pr: number, sha: string): Promise<{ merged: boolean; sha: string | null; message: string }> {
    try {
      const { data } = await this.octokit.rest.pulls.merge({ ...split(repo), pull_number: pr, sha, merge_method: "merge" });
      return { merged: Boolean(data.merged), sha: data.sha ?? null, message: data.message ?? "" };
    } catch (e: any) {
      return { merged: false, sha: null, message: String(e?.message ?? e).slice(0, 200) };
    }
  }

  private async mergedPrsFor(repo: string, sha: string): Promise<number[]> {
    const { data } = await this.octokit.rest.repos.listPullRequestsAssociatedWithCommit({ ...split(repo), commit_sha: sha });
    return (data ?? []).filter((p: any) => p.merged_at && p.merge_commit_sha === sha).map((p: any) => p.number);
  }

  /** True only when `sha` is the merge (or squash) commit of a merged PR — i.e. not a direct push. */
  async isMergedPrCommit(repo: string, sha: string): Promise<{ ok: boolean; prNumbers: number[] }> {
    const prNumbers = await this.mergedPrsFor(repo, sha);
    return { ok: prNumbers.length > 0, prNumbers };
  }

  /** Merged PRs whose merge commits lie in (fromSha, toSha]. */
  async prsInRange(repo: string, fromSha: string | null, toSha: string): Promise<number[]> {
    if (!fromSha) return this.mergedPrsFor(repo, toSha);
    const { data } = await this.octokit.rest.repos.compareCommits({ ...split(repo), base: fromSha, head: toSha, per_page: 250 });
    const out: number[] = [];
    for (const c of data.commits ?? []) for (const n of await this.mergedPrsFor(repo, c.sha)) if (!out.includes(n)) out.push(n);
    return out;
  }
}
