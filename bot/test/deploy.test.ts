import { describe, it, expect } from "vitest";
import { onMention } from "../src/flows/request.ts";
import { onGithubEvent } from "../src/flows/github-events.ts";
import { onButton } from "../src/flows/buttons.ts";
import { makeDeps, ME, PROJECT, BOT_LOGIN, SHA1, SHA2, SHA3 } from "./fakes.ts";

/** Request DSK-1 → PR #6 merged; Jira in 검토 중. */
async function merged() {
  const ctx = makeDeps();
  await onMention(ctx.deps, { channel: "C1", user: ME, ts: "500.000", text: "<@UBOT> 장바구니 버그" });
  await onGithubEvent(ctx.deps, "pull_request", { action: "opened", pull_request: { number: 6, title: "DSK-1 수정", head: { ref: "claude/DSK-1-x", sha: SHA1 }, user: { login: BOT_LOGIN }, html_url: "u", body: "" } }, PROJECT);
  ctx.store.updateRequest(1, { state: "merged" });
  return ctx;
}
const push = (after: string, ref = "refs/heads/main") => ({ ref, after, deleted: false });
const deployButtons = (ctx: Awaited<ReturnType<typeof merged>>) => ctx.store.openDeployButtons("deskora");
const press = (ctx: Awaited<ReturnType<typeof merged>>, actionId: string, user = ME) =>
  onButton(ctx.deps, { actionId, user, channel: "C1", messageTs: "x" });

describe("main push → [배포 승인]", () => {
  it("push of merged pr commit posts deploy button in request thread", async () => {
    const ctx = await merged();
    ctx.github.mergedPrCommits.set(SHA2, [6]);
    await onGithubEvent(ctx.deps, "push", push(SHA2), PROJECT);
    const post = ctx.slack.posts.at(-1)!;
    expect(post.threadTs).toBe("500.000");
    expect(post.blocks).toBeDefined();
    expect(post.text).toContain("*배포 대기* · deskora 2222222 (PR #6)");
    expect(deployButtons(ctx)).toEqual([expect.objectContaining({ sha: SHA2, requestId: 1, kind: "deploy" })]);
  });

  it("push from outside slack posts in channel", async () => {
    const ctx = await merged();
    ctx.github.mergedPrCommits.set(SHA3, [9]);
    await onGithubEvent(ctx.deps, "push", push(SHA3), PROJECT);
    expect(ctx.slack.posts.at(-1)!.threadTs).toBeNull();
    expect(deployButtons(ctx)[0]).toMatchObject({ sha: SHA3, requestId: null });
  });

  it("direct push posts warning without button", async () => {
    const ctx = await merged();
    await onGithubEvent(ctx.deps, "push", push(SHA3), PROJECT);
    expect(ctx.slack.posts.at(-1)!.text).toContain("main 직접 푸시 감지");
    expect(ctx.slack.posts.at(-1)!.blocks).toBeUndefined();
    expect(deployButtons(ctx)).toEqual([]);
  });

  it("other branches and branch deletions are ignored", async () => {
    const ctx = await merged();
    const before = ctx.slack.posts.length;
    await onGithubEvent(ctx.deps, "push", push(SHA2, "refs/heads/claude/x"), PROJECT);
    await onGithubEvent(ctx.deps, "push", { ref: "refs/heads/main", after: "0".repeat(40), deleted: true }, PROJECT);
    expect(ctx.slack.posts.length).toBe(before);
  });
});

describe("[배포 승인]", () => {
  async function withDeployButton(sha = SHA2) {
    const ctx = await merged();
    ctx.github.mergedPrCommits.set(sha, [6]);
    await onGithubEvent(ctx.deps, "push", push(sha), PROJECT);
    return { ...ctx, button: deployButtons(ctx).find((b) => b.sha === sha)! };
  }

  it("deploy button pressed twice runs deploy once", async () => {
    const ctx = await withDeployButton();
    await Promise.all([press(ctx, ctx.button.actionId), press(ctx, ctx.button.actionId)]);
    expect(ctx.deployer.calls).toEqual([{ project: "deskora", sha: SHA2 }]);
  });

  it("deployed moves included tickets to 완료 and supersedes older buttons", async () => {
    const ctx = await merged();
    ctx.github.mergedPrCommits.set(SHA1, [5]);
    ctx.github.mergedPrCommits.set(SHA2, [6]);
    await onGithubEvent(ctx.deps, "push", push(SHA1), PROJECT);
    await onGithubEvent(ctx.deps, "push", push(SHA2), PROJECT);
    const [older, newer] = deployButtons(ctx);
    ctx.github.range = [5, 6];
    await press(ctx, newer.actionId);
    expect(ctx.jira.status("DSK-1")).toBe("완료");
    expect(ctx.store.requestByPr("deskora", 6)!.state).toBe("deployed");
    expect(ctx.store.button(older.actionId)!.state).toBe("superseded");
    expect(ctx.slack.updates.some((u) => u.ts === older.messageTs && u.text.includes("이미 배포에 포함됨"))).toBe(true);
    expect(ctx.slack.texts()).toContain("*배포 완료* · deskora 2222222");
  });

  it("deploying an older commit leaves newer deploy buttons open", async () => {
    const ctx = await merged();
    ctx.github.mergedPrCommits.set(SHA1, [5]);
    ctx.github.mergedPrCommits.set(SHA2, [6]);
    await onGithubEvent(ctx.deps, "push", push(SHA1), PROJECT);
    await onGithubEvent(ctx.deps, "push", push(SHA2), PROJECT);
    const [older, newer] = deployButtons(ctx);
    await press(ctx, older.actionId);
    expect(ctx.store.button(newer.actionId)!.state).toBe("open");
  });

  it("stale shows 이미 배포에 포함됨", async () => {
    const ctx = await withDeployButton();
    ctx.deployer.outcome = { result: "stale" };
    await press(ctx, ctx.button.actionId);
    expect(ctx.store.button(ctx.button.actionId)!.state).toBe("superseded");
    expect(ctx.slack.updates.at(-1)!.text).toContain("이미 배포에 포함됨");
  });

  it("busy reopens button", async () => {
    const ctx = await withDeployButton();
    ctx.deployer.outcome = { result: "busy" };
    await press(ctx, ctx.button.actionId);
    expect(ctx.store.button(ctx.button.actionId)!.state).toBe("open");
    expect(ctx.slack.ephemerals.at(-1)!.text).toContain("다른 배포 진행 중");
  });

  it("non-merged commit refused before ssh", async () => {
    const ctx = await withDeployButton();
    ctx.github.mergedPrCommits.delete(SHA2);
    await press(ctx, ctx.button.actionId);
    expect(ctx.deployer.calls).toEqual([]);
    expect(ctx.store.button(ctx.button.actionId)!.state).toBe("failed");
  });

  it("other user cannot deploy", async () => {
    const ctx = await withDeployButton();
    await press(ctx, ctx.button.actionId, "U_OTHER");
    expect(ctx.deployer.calls).toEqual([]);
    expect(ctx.store.button(ctx.button.actionId)!.state).toBe("open");
  });

  it("rolled_back reports the site was restored", async () => {
    const ctx = await withDeployButton();
    ctx.deployer.outcome = { result: "rolled_back", detail: "상태 확인 실패" };
    await press(ctx, ctx.button.actionId);
    expect(ctx.store.button(ctx.button.actionId)!.state).toBe("failed");
    expect(ctx.slack.texts()).toMatch(/되돌/);
    expect(ctx.jira.status("DSK-1")).toBe("검토 중");
  });

  it("rollback_failed posts urgent message", async () => {
    const ctx = await withDeployButton();
    ctx.deployer.outcome = { result: "rollback_failed", detail: "되돌린 뒤에도 비정상" };
    await press(ctx, ctx.button.actionId);
    expect(ctx.slack.texts()).toContain("🚨 바로 확인 필요");
    expect(ctx.store.button(ctx.button.actionId)!.state).toBe("failed");
  });
});
