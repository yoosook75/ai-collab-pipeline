import { describe, it, expect } from "vitest";
import { GitHub } from "../src/github.ts";

const REPO = "yoosook75/deskora";
const SHA = "a".repeat(40);
const REQUIRED = ["server-tests", "client-checks", "secret-scan"];

function fakeOctokit(over: Record<string, any> = {}) {
  const calls: { name: string; args: any }[] = [];
  const rec = (name: string, result: any) => async (args: any) => {
    calls.push({ name, args });
    return { data: typeof result === "function" ? result(args) : result };
  };
  const octo = {
    rest: {
      issues: { create: rec("issues.create", { number: 9 }), createComment: rec("issues.createComment", {}) },
      repos: {
        createDispatchEvent: rec("repos.createDispatchEvent", {}),
        listPullRequestsAssociatedWithCommit: rec("repos.listPRs", over.prsForCommit ?? []),
        compareCommits: rec("repos.compareCommits", over.compare ?? { commits: [] }),
      },
      pulls: {
        get: rec("pulls.get", over.pr ?? {}),
        merge: rec("pulls.merge", over.merge ?? { merged: true, sha: "m".repeat(40), message: "ok" }),
      },
      checks: { listForRef: rec("checks.listForRef", { check_runs: over.runs ?? [] }) },
    },
  };
  return { gh: new GitHub(octo as any), calls };
}

const run = (name: string, status: string, conclusion: string | null, id = 1) => ({ id, name, status, conclusion });

describe("GitHub.checks", () => {
  it("all required success → success", async () => {
    const { gh } = fakeOctokit({ runs: REQUIRED.map((n, i) => run(n, "completed", "success", i)) });
    expect(await gh.checks(REPO, SHA, REQUIRED)).toEqual({ state: "success", failed: [] });
  });

  it("missing required check → pending", async () => {
    const { gh } = fakeOctokit({ runs: [run("server-tests", "completed", "success")] });
    expect((await gh.checks(REPO, SHA, REQUIRED)).state).toBe("pending");
  });

  it("any failure → failure with names", async () => {
    const { gh } = fakeOctokit({ runs: [run("server-tests", "completed", "failure"), run("client-checks", "completed", "success"), run("secret-scan", "in_progress", null)] });
    expect(await gh.checks(REPO, SHA, REQUIRED)).toEqual({ state: "failure", failed: ["server-tests"] });
  });

  it("uses the newest run when a check was re-run", async () => {
    const { gh } = fakeOctokit({ runs: [run("server-tests", "completed", "failure", 1), run("server-tests", "completed", "success", 5), run("client-checks", "completed", "success", 2), run("secret-scan", "completed", "success", 3)] });
    expect((await gh.checks(REPO, SHA, REQUIRED)).state).toBe("success");
  });
});

describe("GitHub", () => {
  it("merge passes sha", async () => {
    const { gh, calls } = fakeOctokit();
    const r = await gh.merge(REPO, 6, SHA);
    expect(r.merged).toBe(true);
    expect(calls[0].args).toMatchObject({ owner: "yoosook75", repo: "deskora", pull_number: 6, sha: SHA });
  });

  it("isMergedPrCommit false for direct push (no PR) and for unmerged PR", async () => {
    expect((await fakeOctokit({ prsForCommit: [] }).gh.isMergedPrCommit(REPO, SHA)).ok).toBe(false);
    const unmerged = [{ number: 5, merged_at: null, merge_commit_sha: SHA }];
    expect((await fakeOctokit({ prsForCommit: unmerged }).gh.isMergedPrCommit(REPO, SHA)).ok).toBe(false);
    const merged = [{ number: 5, merged_at: "2026-11-30T00:00:00Z", merge_commit_sha: SHA }];
    expect(await fakeOctokit({ prsForCommit: merged }).gh.isMergedPrCommit(REPO, SHA)).toEqual({ ok: true, prNumbers: [5] });
  });

  it("dispatch sends event_type slack-request with payload", async () => {
    const { gh, calls } = fakeOctokit();
    await gh.dispatch(REPO, { issue: 9, instruction: "고쳐줘", jiraKey: "DSK-1" });
    expect(calls[0].args).toMatchObject({ owner: "yoosook75", repo: "deskora", event_type: "slack-request", client_payload: { issue: 9, instruction: "고쳐줘", jiraKey: "DSK-1" } });
  });

  it("getPr maps fields", async () => {
    const { gh } = fakeOctokit({ pr: { number: 6, state: "open", merged: false, head: { sha: SHA, ref: "claude/DSK-1-x" }, merge_commit_sha: null, title: "DSK-1 x", html_url: "u", body: "Closes #9" } });
    expect(await gh.getPr(REPO, 6)).toEqual({ number: 6, state: "open", merged: false, headSha: SHA, mergeCommitSha: null, title: "DSK-1 x", htmlUrl: "u", headRef: "claude/DSK-1-x", body: "Closes #9" });
  });

  it("prsInRange collects merged PRs whose merge commit is in the range", async () => {
    const B = "b".repeat(40);
    const { gh } = fakeOctokit({
      compare: { commits: [{ sha: SHA }, { sha: B }] },
      prsForCommit: (args: any) => args.commit_sha === B ? [{ number: 7, merged_at: "t", merge_commit_sha: B }] : [{ number: 3, merged_at: null, merge_commit_sha: null }],
    });
    expect(await gh.prsInRange(REPO, "0".repeat(40), B)).toEqual([7]);
  });
});
