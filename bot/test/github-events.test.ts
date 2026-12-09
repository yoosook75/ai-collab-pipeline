import { describe, it, expect } from "vitest";
import { onMention } from "../src/flows/request.ts";
import { onGithubEvent } from "../src/flows/github-events.ts";
import { makeDeps, ME, PROJECT, BOT_LOGIN, SHA1, SHA2 } from "./fakes.ts";

async function withRequest() {
  const ctx = makeDeps();
  await onMention(ctx.deps, { channel: "C1", user: ME, ts: "500.000", text: "<@UBOT> 장바구니 버그" });
  return ctx;
}

const prOpened = (over: Record<string, any> = {}) => ({
  action: "opened",
  pull_request: { number: 6, title: "DSK-1 장바구니 수량 수정", head: { ref: "claude/DSK-1-cart", sha: SHA1 }, user: { login: BOT_LOGIN }, html_url: "https://gh/pr/6", body: "Closes #1", ...over },
});
const ciDone = (sha = SHA1, pr = 6) => ({ action: "completed", workflow_run: { name: "ci", head_sha: sha, conclusion: "success", display_title: "x", pull_requests: [{ number: pr, head: { sha } }] } });

describe("onGithubEvent", () => {
  it("pr opened by bot links by jira key, moves 검토 중", async () => {
    const { deps, jira, store, slack } = await withRequest();
    await onGithubEvent(deps, "pull_request", prOpened(), PROJECT);
    expect(store.requestByThread("C1", "500.000")).toMatchObject({ prNumber: 6, state: "pr_open" });
    expect(jira.status("DSK-1")).toBe("검토 중");
    expect(slack.posts.at(-1)!.threadTs).toBe("500.000");
    expect(slack.posts.at(-1)!.text).toContain("https://gh/pr/6");
  });

  it("pr from a human (not bot) is ignored", async () => {
    const { deps, store, jira } = await withRequest();
    await onGithubEvent(deps, "pull_request", prOpened({ user: { login: "yoosook75" } }), PROJECT);
    expect(store.requestByThread("C1", "500.000")!.prNumber).toBeNull();
    expect(jira.status("DSK-1")).toBe("진행 중");
  });

  it("pr without jira key falls back to Closes #issue", async () => {
    const { deps, store } = await withRequest();
    await onGithubEvent(deps, "pull_request", prOpened({ title: "README 수정", head: { ref: "claude/issue-1", sha: SHA1 } }), PROJECT);
    expect(store.requestByThread("C1", "500.000")!.prNumber).toBe(6);
  });

  it("checks success posts merge button once per sha", async () => {
    const { deps, github, slack, store } = await withRequest();
    await onGithubEvent(deps, "pull_request", prOpened(), PROJECT);
    github.setPr(6, { headSha: SHA1 });
    await onGithubEvent(deps, "workflow_run", ciDone(), PROJECT);
    await onGithubEvent(deps, "workflow_run", ciDone(), PROJECT);
    const withButton = slack.posts.filter((p) => p.blocks);
    expect(withButton).toHaveLength(1);
    expect(withButton[0].text).toContain("자동 검사를 통과했어요.\n병합 전에 검토해 주세요.");
    const b = store.buttonsForPr("deskora", 6, "merge");
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ sha: SHA1, state: "open", messageTs: withButton[0].ts });
  });

  it("checks failure lists failed checks", async () => {
    const { deps, github, slack } = await withRequest();
    await onGithubEvent(deps, "pull_request", prOpened(), PROJECT);
    github.setPr(6, { headSha: SHA1 });
    github.checkResult = { state: "failure", failed: ["server-tests"] };
    await onGithubEvent(deps, "workflow_run", ciDone(), PROJECT);
    await onGithubEvent(deps, "workflow_run", ciDone(), PROJECT);
    const fails = slack.posts.filter((p) => p.text.includes("검사 실패"));
    expect(fails).toHaveLength(1);
    expect(fails[0].text).toContain("server-tests");
  });

  it("checks pending posts nothing; stale sha ignored", async () => {
    const { deps, github, slack } = await withRequest();
    await onGithubEvent(deps, "pull_request", prOpened(), PROJECT);
    const before = slack.posts.length;
    github.setPr(6, { headSha: SHA2 });
    await onGithubEvent(deps, "workflow_run", ciDone(SHA1), PROJECT);
    github.setPr(6, { headSha: SHA1 });
    github.checkResult = { state: "pending", failed: [] };
    await onGithubEvent(deps, "workflow_run", ciDone(SHA1), PROJECT);
    expect(slack.posts.length).toBe(before);
  });

  it("synchronize supersedes open merge button", async () => {
    const { deps, github, slack, store } = await withRequest();
    await onGithubEvent(deps, "pull_request", prOpened(), PROJECT);
    github.setPr(6, { headSha: SHA1 });
    await onGithubEvent(deps, "workflow_run", ciDone(), PROJECT);
    await onGithubEvent(deps, "pull_request", { action: "synchronize", pull_request: { number: 6, head: { sha: SHA2 }, user: { login: BOT_LOGIN } } }, PROJECT);
    expect(store.buttonsForPr("deskora", 6, "merge")[0].state).toBe("superseded");
    expect(slack.updates.at(-1)!.text).toContain("새 커밋이 올라와 다시 검사 중");
  });

  it("relays ai question to thread", async () => {
    const { deps, slack, store, jira } = await withRequest();
    await onGithubEvent(deps, "issue_comment", { action: "created", issue: { number: 1 }, comment: { body: "질문: 수량 0도 허용할까요?", user: { login: BOT_LOGIN } } }, PROJECT);
    expect(slack.posts.at(-1)!.text).toContain("수량 0도 허용할까요?");
    expect(store.requestByThread("C1", "500.000")!.state).toBe("asking");
    expect(jira.status("DSK-1")).toBe("진행 중");
  });

  it("ai question markdown is converted to readable slack mrkdwn", async () => {
    const { deps, slack } = await withRequest();
    const body = "질문: 두 가지로 읽혀요.\n## 선택지\n- **A안** 0 허용\n- **B안** 1부터";
    await onGithubEvent(deps, "issue_comment", { action: "created", issue: { number: 1 }, comment: { body, user: { login: BOT_LOGIN } } }, PROJECT);
    const text = slack.posts.at(-1)!.text;
    expect(text).toContain("두 가지로 읽혀요.\n\n*선택지*\n\n• *A안* 0 허용\n\n• *B안* 1부터");
    expect(text).not.toContain("**");
  });

  it("ai progress comments (not questions) and human comments are not relayed", async () => {
    const { deps, slack } = await withRequest();
    const before = slack.posts.length;
    await onGithubEvent(deps, "issue_comment", { action: "created", issue: { number: 1 }, comment: { body: "Claude finished @yoosook75's task", user: { login: BOT_LOGIN } } }, PROJECT);
    await onGithubEvent(deps, "issue_comment", { action: "created", issue: { number: 1 }, comment: { body: "질문: 사람", user: { login: "someone" } } }, PROJECT);
    expect(slack.posts.length).toBe(before);
  });

  it("ai run failure posts to thread", async () => {
    const { deps, slack, jira } = await withRequest();
    await onGithubEvent(deps, "workflow_run", { action: "completed", workflow_run: { name: "claude", event: "repository_dispatch", conclusion: "failure", display_title: "claude #1", html_url: "https://gh/run/9", head_sha: SHA1, pull_requests: [] } }, PROJECT);
    expect(slack.posts.at(-1)!.text).toContain("AI 작업 실패");
    expect(slack.posts.at(-1)!.text).toContain("https://gh/run/9");
    expect(jira.status("DSK-1")).toBe("진행 중");
  });
});
