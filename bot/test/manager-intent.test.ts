import { describe, it, expect } from "vitest";
import { parseIntent, isChange, KINDS } from "../src/manager/intent.ts";

const ok = (raw: unknown) => parseIntent(JSON.stringify(raw));

describe("parseIntent", () => {
  it("accepts every kind with its args", () => {
    const good: unknown[] = [
      { kind: "server_status", args: {} },
      { kind: "hosting_summary", args: { hosting: "g5chatbot" } },
      { kind: "traffic_top", args: { count: 5 } },
      { kind: "traffic_top", args: {} },
      { kind: "incidents", args: {} },
      { kind: "backups", args: {} },
      { kind: "recent_logs", args: { count: 10, hosting: "g5chatbot.twstore.kr" } },
      { kind: "approvals", args: {} },
      { kind: "set_limits", args: { hosting: "g5chatbot", disk_mb: 2000 } },
      { kind: "set_limits", args: { hosting: "g5chatbot", bw_mb: 3000 } },
      { kind: "web_service", args: { hosting: "g5chatbot", action: "stop" } },
      { kind: "restart_service", args: { server: "VPS 6", service: "nginx" } },
    ];
    for (const g of good) expect(ok(g)).toEqual(g);
    expect(KINDS).toHaveLength(10);
  });

  it("passes unknown through with its reason", () => {
    expect(ok({ kind: "unknown", reason: "날씨 질문" })).toEqual({ kind: "unknown", reason: "날씨 질문" });
  });

  it("treats anything off the format as unknown", () => {
    const bad: unknown[] = [
      { kind: "drop_tables", args: {} },
      { kind: "server_status", args: {}, extra: 1 },
      { kind: "server_status" },
      { kind: "hosting_summary", args: { hosting: "g5", password: "x" } },
      { kind: "hosting_summary", args: {} },
      { kind: "set_limits", args: { hosting: "g5chatbot", disk_mb: "2000" } },
      { kind: "set_limits", args: { hosting: "g5chatbot" } },
      { kind: "set_limits", args: { hosting: "g5chatbot", disk_mb: 2000.5 } },
      { kind: "set_limits", args: { hosting: "g5chatbot", disk_mb: -1 } },
      { kind: "web_service", args: { hosting: "g5chatbot", action: "delete" } },
      { kind: "restart_service", args: { server: "VPS 6", service: "sshd" } },
      { kind: "hosting_summary", args: { hosting: "a".repeat(254) } },
      { kind: "hosting_summary", args: { hosting: "" } },
      { kind: "traffic_top", args: { count: 0 } },
      { kind: "traffic_top", args: { count: 21 } },
      [],
      null,
      "server_status",
    ];
    for (const b of bad) expect(ok(b).kind, JSON.stringify(b)).toBe("unknown");
    expect(parseIntent("not json").kind).toBe("unknown");
    expect(parseIntent("").kind).toBe("unknown");
  });

  it("finds the JSON object when the model wraps it in a code fence", () => {
    expect(parseIntent('```json\n{"kind":"backups","args":{}}\n```')).toEqual({ kind: "backups", args: {} });
  });
});

describe("isChange", () => {
  it("marks only the three changes", () => {
    expect(isChange(ok({ kind: "set_limits", args: { hosting: "g", disk_mb: 200 } }))).toBe(true);
    expect(isChange(ok({ kind: "web_service", args: { hosting: "g", action: "start" } }))).toBe(true);
    expect(isChange(ok({ kind: "restart_service", args: { server: "VPS 6", service: "mariadb" } }))).toBe(true);
    expect(isChange(ok({ kind: "backups", args: {} }))).toBe(false);
    expect(isChange({ kind: "unknown", reason: "" })).toBe(false);
  });
});
