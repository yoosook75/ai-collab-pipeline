import { describe, it, expect, vi, afterEach } from "vitest";
import { onMention } from "../src/flows/request.ts";
import { onManagerMention } from "../src/flows/manager.ts";
import type { ClaudeRunner } from "../src/manager/ai.ts";
import type { Intent } from "../src/manager/intent.ts";
import type { Result, SlackRef } from "../src/manager/client.ts";
import { CAN_DO, UNREACHABLE, AI_DOWN } from "../src/manager/replies.ts";
import { makeDeps, ME } from "./fakes.ts";

const CH = "C0MANAGER";

class FakeManager {
  queries: { intent: Intent; slack: SlackRef }[] = [];
  requests: { intent: Intent; slack: SlackRef }[] = [];
  next: Result = { ok: true, body: {} };
  async query(intent: Intent, slack: SlackRef) { this.queries.push({ intent, slack }); return this.next; }
  async createRequest(intent: Intent, slack: SlackRef) { this.requests.push({ intent, slack }); return this.next; }
  async status(_id: number): Promise<Result> { return { ok: true, body: {} }; }
}

function setup(intent: unknown) {
  const t = makeDeps();
  const manager = new FakeManager();
  const inputs: string[] = [];
  const run: ClaudeRunner = async (_a, _e, _t, input) => {
    inputs.push(input);
    return { ok: true, stdout: JSON.stringify({ type: "result", is_error: false, result: typeof intent === "string" ? intent : JSON.stringify(intent) }) };
  };
  t.deps.cfg.manager = { channelId: CH, apiUrl: "http://m", allowedUsers: [ME], model: "haiku", timeoutSec: 60 };
  t.deps.cfg.secrets.claudeOauthToken = "tok";
  t.deps.manager = { client: manager, run };
  return { ...t, manager, inputs };
}
const mention = (over: Record<string, string> = {}) => ({ channel: CH, user: ME, ts: "700.000", text: "<@UBOT> g5chatbot 요약해줘", ...over });

afterEach(() => vi.restoreAllMocks());

describe("#manager", () => {
  it("answers a lookup in the thread", async () => {
    const t = setup({ kind: "hosting_summary", args: { hosting: "g5chatbot" } });
    t.manager.next = { ok: true, body: { intent: "hosting_summary", data: { hosting: null, candidates: [] } } };
    await onMention(t.deps, mention());
    expect(t.inputs).toEqual(["g5chatbot 요약해줘"]);
    expect(t.manager.queries[0]).toEqual({ intent: { kind: "hosting_summary", args: { hosting: "g5chatbot" } }, slack: { channel: CH, thread_ts: "700.000", user: ME } });
    expect(t.slack.posts.map((p) => [p.threadTs, p.text])).toEqual([["700.000", "확인 중입니다…"], ["700.000", "그 이름의 호스팅을 찾지 못했습니다."]]);
  });

  it("creates a request for a change intent and stores it for the poller", async () => {
    const t = setup({ kind: "set_limits", args: { hosting: "g5chatbot", disk_mb: 2000 } });
    t.manager.next = { ok: true, body: { id: 9, summary: "g5chatbot 디스크 1000MB → 2000MB", approve_url: "https://m/approvals?open=9" } };
    await onMention(t.deps, mention());
    expect(t.manager.queries).toEqual([]);
    expect(t.manager.requests).toHaveLength(1);
    expect(t.slack.texts()).toContain("승인 요청을 만들었습니다");
    expect(t.store.openManagerRequests()).toEqual([expect.objectContaining({ managerId: 9, channelId: CH, threadTs: "700.000" })]);
  });

  it("says the request was not created when MANAGER is unreachable", async () => {
    const t = setup({ kind: "web_service", args: { hosting: "g5chatbot", action: "stop" } });
    t.manager.next = { ok: false, kind: "unreachable" };
    await onMention(t.deps, mention());
    expect(t.slack.posts.at(-1)!.text).toBe("MANAGER에 닿지 못해 승인 요청을 만들지 않았습니다. 잠시 뒤 다시 말씀해 주세요.");
    expect(t.store.openManagerRequests()).toEqual([]);
  });

  it("shows MANAGER's refusal with candidates", async () => {
    const t = setup({ kind: "restart_service", args: { server: "VPS 6", service: "nginx" } });
    t.manager.next = { ok: false, kind: "refused", message: "지금 장애가 없어 재시작 요청을 만들지 않았습니다." };
    await onMention(t.deps, mention());
    expect(t.slack.posts.at(-1)!.text).toBe("지금 장애가 없어 재시작 요청을 만들지 않았습니다.");
  });

  it("answers a lookup MANAGER cannot reach with the fixed line", async () => {
    const t = setup({ kind: "backups", args: {} });
    t.manager.next = { ok: false, kind: "unreachable" };
    await onMention(t.deps, mention());
    expect(t.slack.posts.at(-1)!.text).toBe(UNREACHABLE);
  });

  it("answers unknown with what it can do, and the AI failing with the fixed line", async () => {
    const t = setup({ kind: "unknown", reason: "날씨" });
    await onMention(t.deps, mention({ text: "<@UBOT> 오늘 날씨 어때" }));
    expect(t.slack.posts.at(-1)!.text).toBe(`요청을 알아듣지 못했습니다.\n\n${CAN_DO}`);
    const u = setup("x");
    u.deps.manager!.run = async () => ({ ok: false, reason: "timeout" });
    await onMention(u.deps, mention());
    expect(u.slack.posts.at(-1)!.text).toBe(AI_DOWN);
    expect(u.manager.queries).toEqual([]);
  });

  it("refuses users outside manager.allowedUsers, even if they may make development requests", async () => {
    const t = setup({ kind: "backups", args: {} });
    t.deps.cfg.allowedSlackUsers.push("U_DEV");
    await onMention(t.deps, mention({ user: "U_DEV" }));
    expect(t.slack.ephemerals).toEqual([{ channel: CH, user: "U_DEV", text: "MANAGER 일은 허용된 사람만 시킬 수 있어요." }]);
    expect(t.inputs).toEqual([]);
    expect(t.slack.posts).toEqual([]);
  });

  it("tells the owner, privately, to start a new message when they mention @ai inside a thread", async () => {
    const t = setup({ kind: "backups", args: {} });
    await onMention(t.deps, mention({ ts: "701.000", threadTs: "700.000" }));
    expect(t.inputs).toEqual([]);
    expect(t.slack.posts).toEqual([]);
    expect(t.slack.ephemerals).toEqual([{ channel: CH, user: ME, text: "스레드 안의 말은 읽지 않습니다. 채널에 새 메시지로 @ai 를 불러 주세요." }]);
  });

  it("says MANAGER is busy when it is rate limited", async () => {
    const t = setup({ kind: "backups", args: {} });
    t.manager.next = { ok: false, kind: "busy", message: "요청이 너무 많습니다." };
    await onMention(t.deps, mention());
    expect(t.slack.posts.at(-1)!.text).toBe("요청이 너무 많습니다.");
  });

  it("handles a repeated event once", async () => {
    const t = setup({ kind: "backups", args: {} });
    t.manager.next = { ok: true, body: { intent: "backups", data: { servers: [], manager_db: null } } };
    await onMention(t.deps, mention());
    await onMention(t.deps, mention());
    expect(t.inputs).toHaveLength(1);
  });

  it("asks what to do when the mention is empty", async () => {
    const t = setup({ kind: "backups", args: {} });
    await onMention(t.deps, mention({ text: "<@UBOT>" }));
    expect(t.slack.posts.map((p) => p.text)).toEqual([CAN_DO]);
    expect(t.inputs).toEqual([]);
  });

  it("leaves #deskora mentions on the Jira flow", async () => {
    const t = setup({ kind: "backups", args: {} });
    await onMention(t.deps, { channel: "C1", user: ME, ts: "500.000", text: "<@UBOT> 버그 고쳐줘" });
    expect(t.jira.issues.size).toBe(1);
    expect(t.inputs).toEqual([]);
  });

  it("never logs the message text", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const t = setup({ kind: "backups", args: {} });
    t.manager.query = async () => { throw new Error("boom"); };
    await onManagerMention(t.deps, mention({ text: "<@UBOT> 비밀스러운 문장" }));
    const logged = JSON.stringify([...spy.mock.calls, ...err.mock.calls]);
    expect(logged).not.toContain("비밀스러운");
    expect(t.slack.posts.at(-1)!.text).toBe(UNREACHABLE);
  });
});
