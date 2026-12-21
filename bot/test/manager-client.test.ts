import { describe, it, expect } from "vitest";
import { ManagerClient } from "../src/manager/client.ts";

const KEY = "k".repeat(64);
const SLACK = { channel: "C0MANAGER", thread_ts: "1.2", user: "U1" };

function fetcher(status: number, body: unknown, throwIt = false) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (throwIt) throw new Error(`connect ECONNREFUSED 172.31.250.2:8091 key=${KEY}`);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe("ManagerClient", () => {
  it("sends the key and JSON bodies to the three endpoints", async () => {
    const f = fetcher(200, { intent: "backups", data: {} });
    const c = new ManagerClient("http://172.31.250.2:8091", KEY, f.fn);
    await c.query({ kind: "backups", args: {} }, SLACK);
    await c.createRequest({ kind: "web_service", args: { hosting: "g5chatbot", action: "stop" } }, SLACK);
    await c.status(7);
    expect(f.calls.map((x) => [x.init.method, x.url])).toEqual([
      ["POST", "http://172.31.250.2:8091/api/bot/query"],
      ["POST", "http://172.31.250.2:8091/api/bot/requests"],
      ["GET", "http://172.31.250.2:8091/api/bot/requests/7"],
    ]);
    const h = new Headers(f.calls[0].init.headers);
    expect(h.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(h.get("accept")).toBe("application/json");
    expect(JSON.parse(String(f.calls[0].init.body))).toEqual({ intent: "backups", args: {}, slack: SLACK });
    expect(JSON.parse(String(f.calls[1].init.body))).toEqual({ intent: "web_service", args: { hosting: "g5chatbot", action: "stop" }, slack: SLACK });
    expect(f.calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("returns the body when MANAGER answers", async () => {
    const c = new ManagerClient("http://m", KEY, fetcher(201, { id: 3, summary: "s", approve_url: "u" }).fn);
    expect(await c.createRequest({ kind: "web_service", args: { hosting: "g", action: "stop" } }, SLACK)).toEqual({ ok: true, body: { id: 3, summary: "s", approve_url: "u" } });
  });

  it("maps a network error or a 5xx to unreachable, never echoing the error", async () => {
    for (const f of [fetcher(0, {}, true), fetcher(500, { message: "SQLSTATE secret" }), fetcher(502, "bad gateway")]) {
      const r = await new ManagerClient("http://m", KEY, f.fn).status(1);
      expect(r).toEqual({ ok: false, kind: "unreachable" });
      expect(JSON.stringify(r)).not.toContain(KEY);
    }
  });

  it("maps refusals with MANAGER's message and candidates", async () => {
    const r = await new ManagerClient("http://m", KEY, fetcher(422, { error: "no_target", message: "아이디로 다시 말씀해 주세요.", candidates: ["g5chatbot"] }).fn)
      .createRequest({ kind: "set_limits", args: { hosting: "g5", disk_mb: 2000 } }, SLACK);
    expect(r).toEqual({ ok: false, kind: "refused", message: "아이디로 다시 말씀해 주세요.", candidates: ["g5chatbot"] });
    expect(await new ManagerClient("http://m", KEY, fetcher(429, { error: "too_many", message: "요청이 너무 많습니다." }).fn).status(1))
      .toEqual({ ok: false, kind: "refused", message: "요청이 너무 많습니다." });
  });

  it("names a wrong key or a wrong door in fixed words", async () => {
    expect(await new ManagerClient("http://m", KEY, fetcher(401, { error: "unauthorized" }).fn).status(1))
      .toEqual({ ok: false, kind: "refused", message: "MANAGER가 봇 열쇠를 받지 않았습니다. 봇 열쇠를 확인해 주세요." });
    expect(await new ManagerClient("http://m", KEY, fetcher(404, "<html>").fn).status(1))
      .toEqual({ ok: false, kind: "refused", message: "MANAGER에서 찾지 못했습니다." });
  });
});
