import { describe, it, expect } from "vitest";
import { replyFor, refusalText, requestCreated, statusLine, CAN_DO, UNREACHABLE, AI_DOWN } from "../src/manager/replies.ts";

describe("replyFor", () => {
  it("server_status", () => {
    const t = replyFor("server_status", { servers: [{ name: "VPS 6", state_text: "정상", cpu_pct: 12.4, mem_pct: 50, disk_pct: 30, sites_text: "사이트 2개 모두 정상",
      open_incidents: 0, reboot: false, services: { nginx: "running", mariadb: "stopped" } }] });
    expect(t).toBe("*서버 상태*\n\n• *VPS 6* · 정상\n  CPU 12% · 메모리 50% · 디스크 30%\n  사이트 2개 모두 정상\n  서비스: nginx 실행 중, mariadb 멈춤");
  });

  it("server_status with unread values and reboot", () => {
    const t = replyFor("server_status", { servers: [{ name: "VPS 6", state_text: "상태 읽지 못함", cpu_pct: null, mem_pct: null, disk_pct: null,
      sites_text: "", open_incidents: 0, reboot: true, services: null }] });
    expect(t).toBe("*서버 상태*\n\n• *VPS 6* · 상태 읽지 못함\n  CPU - · 메모리 - · 디스크 -\n  재부팅이 필요합니다");
  });

  it("hosting_summary", () => {
    expect(replyFor("hosting_summary", { hosting: "g5chatbot", customer: "지오파이브", disk_mb: 320, disk_limit_mb: 1000, traffic_today_mb: 1,
      traffic_limit_mb: 1000, blocked: false, web: "running", expires_on: "2027-12-01" }))
      .toBe("*g5chatbot* (지오파이브)\n\n• 디스크 320MB / 1000MB\n• 오늘 트래픽 1MB / 하루 1000MB\n• 웹서비스 사용 중\n• 만료일 2027-12-01");
    expect(replyFor("hosting_summary", { hosting: "x", customer: null, disk_mb: null, disk_limit_mb: null, traffic_today_mb: 900,
      traffic_limit_mb: null, blocked: true, web: "stopped", expires_on: null }))
      .toBe("*x*\n\n• 디스크 -\n• 오늘 트래픽 900MB / 하루 한도 없음 · 차단됨\n• 웹서비스 중지됨");
  });

  it("hosting_summary candidates", () => {
    expect(replyFor("hosting_summary", { hosting: null, candidates: ["g5chatbot", "g5shop"] }))
      .toBe("정확히 맞는 호스팅이 없습니다. 아이디나 전체 도메인으로 다시 말씀해 주세요.\n\n후보: g5chatbot, g5shop");
    expect(replyFor("hosting_summary", { hosting: null, candidates: [] })).toBe("그 이름의 호스팅을 찾지 못했습니다.");
  });

  it("traffic_top", () => {
    expect(replyFor("traffic_top", { rows: [{ hosting: "big", traffic_today_mb: 900, traffic_limit_mb: 1000, blocked: false },
      { hosting: "g5", traffic_today_mb: 1, traffic_limit_mb: null, blocked: true }] }))
      .toBe("*오늘 트래픽 많은 순*\n\n1. big · 900MB / 하루 1000MB\n\n2. g5 · 1MB / 하루 한도 없음 · 차단됨");
    expect(replyFor("traffic_top", { rows: [] })).toBe("오늘 트래픽 기록이 없습니다.");
  });

  it("incidents", () => {
    const row = { id: 3, server: "VPS 6", kind: "service_down", subject: "nginx", since: "2026-12-21 10:00:00" };
    expect(replyFor("incidents", { open: [row], recovered_24h: [] })).toBe("*진행 중인 장애 1건*\n\n• #3 VPS 6 · 서비스 멈춤 · nginx (2026-12-21 10:00:00부터)");
    expect(replyFor("incidents", { open: [], recovered_24h: [row] })).toBe("진행 중인 장애가 없습니다.\n\n*최근 24시간에 복구된 장애*\n\n• #3 VPS 6 · 서비스 멈춤 · nginx (2026-12-21 10:00:00부터)");
    expect(replyFor("incidents", { open: [], recovered_24h: [] })).toBe("진행 중인 장애가 없습니다.");
  });

  it("backups", () => {
    expect(replyFor("backups", { servers: [{ name: "VPS 6", text: "2개 계정 모두 오늘 백업됨", look: false }],
      manager_db: { last_file: "manager-20261222-033000.sql.gz", last_at: "2026-12-22 03:30:02", size_kb: 812 } }))
      .toBe("*백업*\n\n• VPS 6 · 2개 계정 모두 오늘 백업됨\n• MANAGER DB · 2026-12-22 03:30:02 (812KB)");
    expect(replyFor("backups", { servers: [{ name: "VPS 6", text: "1개 계정 백업 없음", look: true }], manager_db: null }))
      .toBe("*백업*\n\n• VPS 6 · 1개 계정 백업 없음 · 확인 필요\n• MANAGER DB · 백업 파일 없음");
  });

  it("recent_logs", () => {
    expect(replyFor("recent_logs", { rows: [{ at: "2026-12-21 10:00:00", actor: "@ai:U1", target: "g5chatbot", what: "한도 변경", result: "변경됨" }] }))
      .toBe("*최근 기록*\n\n• 2026-12-21 10:00:00 · g5chatbot · 한도 변경 · 변경됨 (@ai:U1)");
    expect(replyFor("recent_logs", { rows: [] })).toBe("기록이 없습니다.");
  });

  it("approvals", () => {
    expect(replyFor("approvals", { rows: [{ id: 4, kind: "set_limits", target: "g5chatbot", summary: "g5chatbot 디스크 1000MB → 2000MB",
      created_at: "2026-12-21 10:00:00", expires_at: "2026-12-22 10:00:00" }] }))
      .toBe("*승인 대기 1건*\n\n• #4 g5chatbot 디스크 1000MB → 2000MB (2026-12-22 10:00:00까지)");
    expect(replyFor("approvals", { rows: [] })).toBe("승인을 기다리는 요청이 없습니다.");
  });

  it("escapes values that would become Slack links or mentions", () => {
    expect(replyFor("recent_logs", { rows: [{ at: "a", actor: "b", target: "<!channel>", what: "x & y", result: "" }] })).toContain("&lt;!channel&gt;");
  });
});

describe("other lines", () => {
  it("refusal with and without candidates", () => {
    expect(refusalText("아이디로 다시 말씀해 주세요.", ["g5chatbot"])).toBe("아이디로 다시 말씀해 주세요.\n\n후보: g5chatbot");
    expect(refusalText(undefined, undefined)).toBe("MANAGER가 이 요청을 받지 않았습니다.");
  });

  it("request created", () => {
    expect(requestCreated({ id: 4, summary: "g5chatbot 디스크 1000MB → 2000MB", approve_url: "https://manager.example.ts.net/approvals?open=4" }))
      .toBe("*승인 요청을 만들었습니다* (#4)\n\ng5chatbot 디스크 1000MB → 2000MB\n\nMANAGER [승인]에서 확인하고 실행해 주세요. 24시간이 지나면 만료됩니다.\n\n<https://manager.example.ts.net/approvals?open=4|승인 화면 열기>");
  });

  it("status lines for every final state", () => {
    expect(statusLine({ id: 4, status: "done", result: "한도를 바꿨습니다." })).toBe("✅ #4 실행했습니다. 한도를 바꿨습니다.");
    expect(statusLine({ id: 4, status: "failed", result: "실행하지 못했습니다." })).toBe("❌ #4 실행하지 못했습니다.");
    expect(statusLine({ id: 4, status: "failed", result: null })).toBe("❌ #4 실행하지 못했습니다.");
    expect(statusLine({ id: 4, status: "rejected", result: null })).toBe("#4 요청을 거절했습니다.");
    expect(statusLine({ id: 4, status: "expired", result: null })).toBe("#4 24시간 안에 승인되지 않아 만료되었습니다.");
    expect(statusLine({ id: 4, status: "void", result: "장애가 이미 복구되어 재시작하지 않았습니다." })).toBe("#4 장애가 이미 복구되어 재시작하지 않았습니다.");
    expect(statusLine({ id: 4, status: "pending", result: null })).toBeNull();
    expect(statusLine({ id: 4, status: "running", result: null })).toBeNull();
  });

  it("fixed lines", () => {
    expect(CAN_DO).toContain("서버 상태");
    expect(CAN_DO).toContain("재시작");
    expect(UNREACHABLE).toBe("MANAGER에 닿지 못했습니다. 잠시 뒤 다시 물어봐 주세요.");
    expect(AI_DOWN).toBe("AI가 응답하지 않았습니다(사용량 한도일 수 있습니다). 잠시 뒤 다시 물어봐 주세요.");
  });
});
