import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pollOnce, GIVE_UP_MS, MAX_AGE_MS } from "../src/manager/poller.ts";
import { Store } from "../src/store.ts";
import type { Result } from "../src/manager/client.ts";
import { makeDeps } from "./fakes.ts";

function setup(answers: Record<number, Result>) {
  const t = makeDeps();
  const asked: number[] = [];
  t.deps.manager = {
    run: async () => ({ ok: false, reason: "failed" }),
    client: {
      query: async () => ({ ok: false, kind: "unreachable" }),
      createRequest: async () => ({ ok: false, kind: "unreachable" }),
      status: async (id: number) => { asked.push(id); return answers[id]; },
    },
  };
  return { ...t, asked };
}

describe("pollOnce", () => {
  it("posts the result once when a request finishes, then stops asking", async () => {
    const finals = ["done", "failed", "rejected", "expired", "void"];
    const answers: Record<number, Result> = {};
    finals.forEach((s, i) => { answers[i + 1] = { ok: true, body: { id: i + 1, status: s, result: s === "done" ? "한도를 바꿨습니다." : null } }; });
    const t = setup(answers);
    finals.forEach((_, i) => t.store.addManagerRequest(i + 1, "C0MANAGER", `70${i}.000`));
    await pollOnce(t.deps);
    expect(t.slack.posts.map((p) => [p.threadTs, p.text])).toEqual([
      ["700.000", "✅ #1 실행했습니다. 한도를 바꿨습니다."],
      ["701.000", "❌ #2 실행하지 못했습니다."],
      ["702.000", "#3 요청을 거절했습니다."],
      ["703.000", "#4 24시간 안에 승인되지 않아 만료되었습니다."],
      ["704.000", "#5 대상이 바뀌어 요청이 취소되었습니다."],
    ]);
    expect(t.store.openManagerRequests()).toEqual([]);
    await pollOnce(t.deps);
    expect(t.slack.posts).toHaveLength(5);
    expect(t.asked).toHaveLength(5);
  });

  it("stays quiet while pending or running", async () => {
    const t = setup({ 1: { ok: true, body: { id: 1, status: "pending", result: null } }, 2: { ok: true, body: { id: 2, status: "running", result: null } } });
    t.store.addManagerRequest(1, "C", "1.0");
    t.store.addManagerRequest(2, "C", "2.0");
    await pollOnce(t.deps);
    expect(t.slack.posts).toEqual([]);
    expect(t.store.openManagerRequests()).toHaveLength(2);
  });

  it("after an hour of failed status calls posts the fallback once and stops", async () => {
    const t = setup({ 1: { ok: false, kind: "unreachable" } });
    t.store.addManagerRequest(1, "C", "1.0");
    const t0 = new Date();
    await pollOnce(t.deps, t0);
    await pollOnce(t.deps, new Date(t0.getTime() + GIVE_UP_MS - 1000));
    expect(t.slack.posts).toEqual([]);
    await pollOnce(t.deps, new Date(t0.getTime() + GIVE_UP_MS));
    expect(t.slack.posts.map((p) => p.text)).toEqual(["#1 결과를 확인하지 못했습니다. MANAGER [승인]에서 봐 주세요."]);
    await pollOnce(t.deps, new Date(t0.getTime() + GIVE_UP_MS * 2));
    expect(t.slack.posts).toHaveLength(1);
  });

  it("a successful call resets the failure clock", async () => {
    const answers: Record<number, Result> = { 1: { ok: false, kind: "unreachable" } };
    const t = setup(answers);
    t.store.addManagerRequest(1, "C", "1.0");
    const t0 = new Date();
    await pollOnce(t.deps, t0);
    answers[1] = { ok: true, body: { id: 1, status: "pending", result: null } };
    await pollOnce(t.deps, new Date(t0.getTime() + 1000));
    answers[1] = { ok: false, kind: "unreachable" };
    await pollOnce(t.deps, new Date(t0.getTime() + GIVE_UP_MS + 2000));
    expect(t.slack.posts).toEqual([]);
  });

  it("keeps a request open when the Slack post fails, to try again", async () => {
    const t = setup({ 1: { ok: true, body: { id: 1, status: "done", result: null } } });
    t.store.addManagerRequest(1, "C", "1.0");
    t.slack.failPosts = 1;
    await pollOnce(t.deps);
    expect(t.store.openManagerRequests()).toHaveLength(1);
    await pollOnce(t.deps);
    expect(t.slack.posts).toHaveLength(1);
    expect(t.store.openManagerRequests()).toEqual([]);
  });

  it("treats MANAGER's rate limit as 'ask again later', not as a failure", async () => {
    const t = setup({ 1: { ok: false, kind: "busy", message: "요청이 너무 많습니다." } });
    t.store.addManagerRequest(1, "C", "1.0");
    const t0 = new Date();
    await pollOnce(t.deps, t0);
    await pollOnce(t.deps, new Date(t0.getTime() + GIVE_UP_MS + 1000));
    expect(t.slack.posts).toEqual([]);
    expect(t.store.openManagerRequests()).toHaveLength(1);
  });

  it("stops following a request after MAX_AGE_MS, whatever MANAGER says, and says so once", async () => {
    const t = setup({ 1: { ok: true, body: { id: 1, status: "running", result: null } } });
    t.store.addManagerRequest(1, "C", "1.0");
    const created = new Date(t.store.openManagerRequests()[0].createdAt);
    await pollOnce(t.deps, new Date(created.getTime() + MAX_AGE_MS - 1000));
    expect(t.slack.posts).toEqual([]);
    await pollOnce(t.deps, new Date(created.getTime() + MAX_AGE_MS));
    expect(t.slack.posts.map((p) => p.text)).toEqual(["#1 결과를 확인하지 못했습니다. MANAGER [승인]에서 봐 주세요."]);
    expect(t.store.openManagerRequests()).toEqual([]);
  });

  it("closes an old request even when the thread can no longer be posted to", async () => {
    const t = setup({ 1: { ok: true, body: { id: 1, status: "done", result: null } } });
    t.store.addManagerRequest(1, "C", "1.0");
    const created = new Date(t.store.openManagerRequests()[0].createdAt);
    t.slack.failPosts = 5;
    await pollOnce(t.deps, new Date(created.getTime() + MAX_AGE_MS));
    expect(t.store.openManagerRequests()).toEqual([]);
  });

  it("resumes open requests after a restart", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "botdb-")), "bot.sqlite");
    const s1 = new Store(file);
    s1.addManagerRequest(4, "C", "4.0");
    s1.close();
    const t = setup({ 4: { ok: true, body: { id: 4, status: "done", result: null } } });
    t.deps.store = new Store(file);
    await pollOnce(t.deps);
    expect(t.slack.posts.map((p) => p.text)).toEqual(["✅ #4 실행했습니다."]);
    t.deps.store.close();
  });
});
