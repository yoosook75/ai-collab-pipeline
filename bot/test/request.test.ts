import { describe, it, expect } from "vitest";
import { onMention, onThreadReply } from "../src/flows/request.ts";
import { makeDeps, ME } from "./fakes.ts";

const mention = (over: Record<string, string> = {}) => ({ channel: "C1", user: ME, ts: "500.000", text: "<@UBOT> 장바구니 수량 버그 고쳐줘", ...over });

describe("onMention", () => {
  it("mention from allowed user creates ticket, issue, dispatch, moves to 진행 중", async () => {
    const { deps, slack, jira, github, store } = makeDeps();
    await onMention(deps, mention());
    expect(jira.issues.get("DSK-1")?.summary).toBe("장바구니 수량 버그 고쳐줘");
    expect(jira.status("DSK-1")).toBe("진행 중");
    expect(github.issues[0]).toMatchObject({ repo: "yoosook75/deskora", title: "DSK-1 장바구니 수량 버그 고쳐줘", number: 1 });
    expect(github.issues[0].body).toContain("https://jira.example/browse/DSK-1");
    expect(github.dispatches[0].payload).toEqual({ issue: 1, instruction: "장바구니 수량 버그 고쳐줘", jiraKey: "DSK-1" });
    const r = store.requestByThread("C1", "500.000")!;
    expect(r).toMatchObject({ jiraKey: "DSK-1", issueNumber: 1, state: "started" });
    expect(slack.posts.every((p) => p.threadTs === "500.000")).toBe(true);
    expect(slack.texts()).toContain("DSK-1 등록 · AI 작업 시작");
  });

  it("a ticket that starts in 아이디어 still moves to 진행 중, then 검토 중 when the PR opens", async () => {
    const { deps, jira } = makeDeps();
    jira.initialStatus = "아이디어";
    await onMention(deps, mention());
    expect(jira.status("DSK-1")).toBe("진행 중");
  });

  it("message without mention is ignored (thread reply of unknown thread)", async () => {
    const { deps, slack, jira } = makeDeps();
    await onThreadReply(deps, { channel: "C1", user: ME, threadTs: "999.000", text: "그냥 메모" });
    expect(slack.posts).toEqual([]);
    expect(jira.issues.size).toBe(0);
  });

  it("mention from other user → ephemeral refusal, nothing created", async () => {
    const { deps, slack, jira, github } = makeDeps();
    await onMention(deps, mention({ user: "U_OTHER" }));
    expect(slack.ephemerals[0].user).toBe("U_OTHER");
    expect(jira.issues.size).toBe(0);
    expect(github.issues).toEqual([]);
  });

  it("mention in unmapped channel is ignored", async () => {
    const { deps, slack, jira } = makeDeps();
    await onMention(deps, mention({ channel: "C_OTHER" }));
    expect(slack.posts).toEqual([]);
    expect(jira.issues.size).toBe(0);
  });

  it("empty mention asks what to do", async () => {
    const { deps, slack, jira } = makeDeps();
    await onMention(deps, mention({ text: "<@UBOT>  " }));
    expect(jira.issues.size).toBe(0);
    expect(slack.texts()).toMatch(/무엇을/);
  });

  it("jira failure posts reason and creates nothing on github", async () => {
    const { deps, slack, jira, github, store } = makeDeps();
    jira.failCreate = true;
    await onMention(deps, mention());
    expect(github.issues).toEqual([]);
    expect(store.requestByThread("C1", "500.000")).toBeUndefined();
    expect(slack.texts()).toMatch(/지라 티켓을 만들지 못했어요/);
  });

  it("mention inside an existing request thread is treated as a reply", async () => {
    const { deps, github } = makeDeps();
    await onMention(deps, mention());
    deps.store.updateRequest(1, { state: "asking" });
    await onMention(deps, mention({ ts: "501.000", threadTs: "500.000", text: "<@UBOT> A 방식으로" }));
    expect(github.issues).toHaveLength(1);
    expect(github.dispatches.at(-1)!.payload.instruction).toBe("사용자 답변: A 방식으로");
  });
});

describe("onThreadReply", () => {
  async function started() {
    const ctx = makeDeps();
    await onMention(ctx.deps, mention());
    return ctx;
  }

  it("thread reply while asking → issue comment + dispatch, state started", async () => {
    const { deps, github, store } = await started();
    store.updateRequest(1, { state: "asking" });
    await onThreadReply(deps, { channel: "C1", user: ME, threadTs: "500.000", text: "A 방식으로 해줘" });
    expect(github.comments.at(-1)).toMatchObject({ n: 1 });
    expect(github.comments.at(-1)!.body).toContain("A 방식으로 해줘");
    expect(github.dispatches.at(-1)!.payload).toEqual({ issue: 1, instruction: "사용자 답변: A 방식으로 해줘", jiraKey: "DSK-1" });
    expect(store.requestByThread("C1", "500.000")!.state).toBe("started");
  });

  it("thread reply while pr_open → pr comment + dispatch with pr number", async () => {
    const { deps, github, store, slack } = await started();
    store.updateRequest(1, { state: "pr_open", prNumber: 6 });
    await onThreadReply(deps, { channel: "C1", user: ME, threadTs: "500.000", text: "버튼 색은 그대로 둬" });
    expect(github.comments.at(-1)).toMatchObject({ n: 6 });
    expect(github.dispatches.at(-1)!.payload).toEqual({ issue: 6, instruction: "PR #6 수정 요청: 버튼 색은 그대로 둬", jiraKey: "DSK-1" });
    expect(slack.texts()).toContain("수정 작업 시작");
  });

  it("reply from other user in a request thread → ephemeral, nothing sent", async () => {
    const { deps, github, slack } = await started();
    const before = github.dispatches.length;
    await onThreadReply(deps, { channel: "C1", user: "U_OTHER", threadTs: "500.000", text: "이것도 해줘" });
    expect(github.dispatches.length).toBe(before);
    expect(slack.ephemerals.at(-1)!.user).toBe("U_OTHER");
  });

  it("reply after merge suggests a new request", async () => {
    const { deps, github, store, slack } = await started();
    store.updateRequest(1, { state: "merged", prNumber: 6 });
    const before = github.dispatches.length;
    await onThreadReply(deps, { channel: "C1", user: ME, threadTs: "500.000", text: "하나 더" });
    expect(github.dispatches.length).toBe(before);
    expect(slack.ephemerals.at(-1)!.text).toMatch(/새 요청/);
  });

  it("reply in unknown thread ignored", async () => {
    const { deps, slack } = await started();
    const before = slack.posts.length;
    await onThreadReply(deps, { channel: "C1", user: ME, threadTs: "777.000", text: "?" });
    expect(slack.posts.length).toBe(before);
    expect(slack.ephemerals).toEqual([]);
  });
});
