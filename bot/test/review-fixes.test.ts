/** Final-review findings, each pinned by a test that failed before its fix. */
import { describe, it, expect } from "vitest";
import { createServer } from "../src/webhooks.ts";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { onMention, onThreadReply } from "../src/flows/request.ts";
import { onGithubEvent, timing } from "../src/flows/github-events.ts";
import { onButton } from "../src/flows/buttons.ts";
import { makeDeps, ME, PROJECT, BOT_LOGIN, SHA1, SHA2 } from "./fakes.ts";

timing.pushRetryDelaysMs = [0, 0, 0];

async function withPr() {
  const ctx = makeDeps();
  await onMention(ctx.deps, { channel: "C1", user: ME, ts: "500.000", text: "<@UBOT> 장바구니 버그" });
  await onGithubEvent(ctx.deps, "pull_request", { action: "opened", pull_request: { number: 6, title: "DSK-1 수정", head: { ref: "claude/DSK-1-x", sha: SHA1 }, user: { login: BOT_LOGIN }, html_url: "u", body: "" } }, PROJECT);
  ctx.github.setPr(6, { headSha: SHA1 });
  return ctx;
}
const ciDone = (sha = SHA1) => ({ action: "completed", workflow_run: { name: "ci", head_sha: sha, pull_requests: [{ number: 6 }] } });
const press = (ctx: ReturnType<typeof makeDeps>, actionId: string) => onButton(ctx.deps, { actionId, user: ME, channel: "C1", messageTs: "x" });

async function withDeployButton() {
  const ctx = await withPr();
  ctx.store.updateRequest(1, { state: "merged" });
  ctx.github.mergedPrCommits.set(SHA2, [6]);
  await onGithubEvent(ctx.deps, "push", { ref: "refs/heads/main", after: SHA2 }, PROJECT);
  return { ...ctx, button: ctx.store.openDeployButtons("deskora")[0] };
}

describe("I1: a button that is re-opened is pressable again in Slack", () => {
  it("busy deploy puts the button back on the message", async () => {
    const ctx = await withDeployButton();
    ctx.deployer.outcome = { result: "busy" };
    await press(ctx, ctx.button.actionId);
    expect(ctx.store.button(ctx.button.actionId)!.state).toBe("open");
    expect(ctx.slack.hasButton(ctx.button.messageTs)).toBe(true);
  });

  it("an error before deploying restores the button", async () => {
    const ctx = await withDeployButton();
    ctx.slack.failPosts = 1; // "배포 시작" post fails
    await press(ctx, ctx.button.actionId);
    expect(ctx.deployer.calls).toEqual([]);
    expect(ctx.store.button(ctx.button.actionId)!.state).toBe("open");
    expect(ctx.slack.hasButton(ctx.button.messageTs)).toBe(true);
  });
});

describe("I2: never re-open after the irreversible step", () => {
  it("merge succeeded but the Slack update failed → stays merged, not re-opened", async () => {
    const ctx = await withPr();
    await onGithubEvent(ctx.deps, "workflow_run", ciDone(), PROJECT);
    const b = ctx.store.buttonsForPr("deskora", 6, "merge")[0];
    ctx.slack.failUpdates = 1;
    await press(ctx, b.actionId);
    expect(ctx.github.merges).toHaveLength(1);
    expect(ctx.store.button(b.actionId)!.state).toBe("done");
    expect(ctx.store.requestByPr("deskora", 6)!.state).toBe("merged");
  });

  it("deploy succeeded but a follow-up Slack call failed → tickets still completed, button not re-opened", async () => {
    const ctx = await withDeployButton();
    ctx.slack.failUpdates = 2; // "배포 중" ok? no: first update is "배포 중" — let it pass, fail the next ones
    ctx.slack.failUpdates = 0;
    const origUpdate = ctx.slack.update.bind(ctx.slack);
    let n = 0;
    ctx.slack.update = async (...a: Parameters<typeof origUpdate>) => { if (++n >= 2) throw new Error("slack down"); return origUpdate(...a); };
    ctx.github.range = [6];
    await press(ctx, ctx.button.actionId);
    expect(ctx.deployer.calls).toHaveLength(1);
    expect(ctx.store.button(ctx.button.actionId)!.state).not.toBe("open");
    expect(ctx.jira.status("DSK-1")).toBe("완료");
  });
});

describe("I3: threads do not get stuck", () => {
  it("failed AI run without a PR lets the next reply retry", async () => {
    const ctx = makeDeps();
    await onMention(ctx.deps, { channel: "C1", user: ME, ts: "500.000", text: "<@UBOT> 버그" });
    await onGithubEvent(ctx.deps, "workflow_run", { action: "completed", workflow_run: { name: "claude", conclusion: "failure", display_title: "claude #1", html_url: "r", pull_requests: [] } }, PROJECT);
    const before = ctx.github.dispatches.length;
    await onThreadReply(ctx.deps, { channel: "C1", user: ME, threadTs: "500.000", text: "다시 해줘" });
    expect(ctx.github.dispatches.length).toBe(before + 1);
    expect(ctx.github.dispatches.at(-1)!.payload.issue).toBe(1);
  });

  it("failed AI run on a PR keeps the PR actionable", async () => {
    const ctx = await withPr();
    await onGithubEvent(ctx.deps, "workflow_run", { action: "completed", workflow_run: { name: "claude", conclusion: "failure", display_title: "claude #6", html_url: "r", pull_requests: [] } }, PROJECT);
    expect(ctx.store.requestByPr("deskora", 6)!.state).toBe("pr_open");
  });

  it("question asked while modifying a PR: answer goes to the PR and the PR stays pr_open", async () => {
    const ctx = await withPr();
    await onGithubEvent(ctx.deps, "issue_comment", { action: "created", issue: { number: 6 }, comment: { body: "질문: 색은?", user: { login: BOT_LOGIN } } }, PROJECT);
    await onThreadReply(ctx.deps, { channel: "C1", user: ME, threadTs: "500.000", text: "파란색" });
    expect(ctx.github.dispatches.at(-1)!.payload.issue).toBe(6);
    expect(ctx.store.requestByPr("deskora", 6)!.state).toBe("pr_open");
    await onGithubEvent(ctx.deps, "workflow_run", ciDone(), PROJECT);
    expect(ctx.store.buttonsForPr("deskora", 6, "merge").some((b) => b.state === "open")).toBe(true);
  });
});

describe("I4: a re-run that passes gets a merge button", () => {
  it("failure then success on the same sha", async () => {
    const ctx = await withPr();
    ctx.github.checksBySha.set(SHA1, { state: "failure", failed: ["secret-scan"] });
    await onGithubEvent(ctx.deps, "workflow_run", ciDone(), PROJECT);
    ctx.github.checksBySha.set(SHA1, { state: "success", failed: [] });
    await onGithubEvent(ctx.deps, "workflow_run", ciDone(), PROJECT);
    expect(ctx.store.buttonsForPr("deskora", 6, "merge").some((b) => b.state === "open")).toBe(true);
  });
});

describe("I5: GitHub's commit→PR index may lag the push webhook", () => {
  it("retries before calling it a direct push", async () => {
    const ctx = await withPr();
    ctx.github.mergedPrCommits.set(SHA2, [6]);
    ctx.github.indexLag = 2;
    await onGithubEvent(ctx.deps, "push", { ref: "refs/heads/main", after: SHA2 }, PROJECT);
    expect(ctx.slack.texts()).not.toContain("직접 푸시");
    expect(ctx.store.openDeployButtons("deskora")).toHaveLength(1);
  });
});

describe("M1↑: untrusted text is escaped for Slack", () => {
  it("AI question cannot ping the channel or hide a link", async () => {
    const ctx = makeDeps();
    await onMention(ctx.deps, { channel: "C1", user: ME, ts: "500.000", text: "<@UBOT> 버그" });
    await onGithubEvent(ctx.deps, "issue_comment", { action: "created", issue: { number: 1 }, comment: { body: "질문: <!channel> <https://evil.example|PR 보기> & 확인", user: { login: BOT_LOGIN } } }, PROJECT);
    const t = ctx.slack.posts.at(-1)!.text;
    expect(t).not.toContain("<!channel>");
    expect(t).not.toContain("<https://evil.example|");
    expect(t).toContain("&lt;!channel&gt;");
  });
});

describe("M3↑: a modification request closes the current merge button", () => {
  it("reply on pr_open supersedes the open merge button", async () => {
    const ctx = await withPr();
    await onGithubEvent(ctx.deps, "workflow_run", ciDone(), PROJECT);
    const b = ctx.store.buttonsForPr("deskora", 6, "merge")[0];
    await onThreadReply(ctx.deps, { channel: "C1", user: ME, threadTs: "500.000", text: "버튼 색 바꿔줘" });
    expect(ctx.store.button(b.actionId)!.state).toBe("superseded");
    expect(ctx.slack.hasButton(b.messageTs)).toBe(false);
  });
});

describe("M5↑: a malformed request URL does not crash the server", () => {
  it("returns 400 and keeps serving", async () => {
    const cfg = { projects: [], secrets: { githubWebhookSecret: "a", jiraWebhookSecret: "b" } } as any;
    const server = createServer(cfg, { github: async () => {}, jira: async () => {} });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: "//[", method: "GET" }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(400);
    expect((await fetch(`http://127.0.0.1:${port}/slackbot/healthz`)).status).toBe(200);
    server.close();
  });
});

describe("live: duplicate [병합] buttons", () => {
  it("workflow_run and check_suite arriving together post one button", async () => {
    const ctx = await withPr();
    await Promise.all([
      onGithubEvent(ctx.deps, "workflow_run", ciDone(), PROJECT),
      onGithubEvent(ctx.deps, "check_suite", { action: "completed", check_suite: { head_sha: SHA1, pull_requests: [{ number: 6 }] } }, PROJECT),
    ]);
    expect(ctx.store.buttonsForPr("deskora", 6, "merge").filter((b) => b.state === "open")).toHaveLength(1);
    expect(ctx.slack.posts.filter((p) => p.blocks)).toHaveLength(1);
  });

  it("after a merge, other open merge buttons of that PR are closed", async () => {
    const ctx = await withPr();
    await onGithubEvent(ctx.deps, "workflow_run", ciDone(), PROJECT);
    const first = ctx.store.buttonsForPr("deskora", 6, "merge")[0];
    // an older duplicate left over from before the fix
    ctx.store.addButton({ ...first, actionId: "merge:dup", messageTs: "999.000" });
    await press(ctx, first.actionId);
    expect(ctx.store.button("merge:dup")!.state).toBe("superseded");
    expect(ctx.slack.hasButton("999.000")).toBe(false);
  });
});
