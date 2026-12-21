import { esc } from "../messages.ts";

/**
 * Every answer in #manager is built here from MANAGER's values with fixed sentences (spec 2026-12-21-manager-slack-ai
 * §5-3): the AI never writes a reply. Values are escaped so a name can never become a mention or a link.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Data = any;

const v = (x: unknown) => esc(String(x));
const pct = (x: unknown) => (typeof x === "number" ? `${Math.round(x)}%` : "-");
const mb = (x: unknown) => (typeof x === "number" ? `${x}MB` : "-");
const daily = (x: unknown) => (typeof x === "number" ? `하루 ${x}MB` : "하루 한도 없음");
const list = (title: string, lines: string[]) => `*${title}*\n\n${lines.join("\n")}`;

const SERVICE_STATE: Record<string, string> = { running: "실행 중", stopped: "멈춤", unknown: "알 수 없음" };
const INCIDENT_KIND: Record<string, string> = {
  service_down: "서비스 멈춤", site_down: "사이트 접속 안 됨", server_unreachable: "서버 연결 안 됨", high_load: "부하 높음",
};

function incidentLine(i: Data): string {
  return `• #${v(i.id)} ${v(i.server ?? "-")} · ${v(INCIDENT_KIND[i.kind] ?? i.kind)}${i.subject ? ` · ${v(i.subject)}` : ""} (${v(i.since)}부터)`;
}

export function replyFor(kind: string, d: Data): string {
  switch (kind) {
    case "server_status":
      return list("서버 상태", (d.servers as Data[]).map((s) => {
        const lines = [`• *${v(s.name)}* · ${v(s.state_text)}`, `  CPU ${pct(s.cpu_pct)} · 메모리 ${pct(s.mem_pct)} · 디스크 ${pct(s.disk_pct)}`];
        if (s.sites_text) lines.push(`  ${v(s.sites_text)}`);
        if (s.services) lines.push(`  서비스: ${Object.entries(s.services).map(([n, st]) => `${v(n)} ${SERVICE_STATE[String(st)] ?? v(st)}`).join(", ")}`);
        if (s.reboot) lines.push("  재부팅이 필요합니다");
        return lines.join("\n");
      }));
    case "hosting_summary": {
      if (!d.hosting) {
        return d.candidates?.length
          ? `정확히 맞는 호스팅이 없습니다. 아이디나 전체 도메인으로 다시 말씀해 주세요.\n\n후보: ${d.candidates.map(v).join(", ")}`
          : "그 이름의 호스팅을 찾지 못했습니다.";
      }
      const lines = [
        `• 디스크 ${typeof d.disk_mb === "number" ? `${d.disk_mb}MB / ${mb(d.disk_limit_mb)}` : "-"}`,
        `• 오늘 트래픽 ${mb(d.traffic_today_mb)} / ${daily(d.traffic_limit_mb)}${d.blocked ? " · 차단됨" : ""}`,
        `• 웹서비스 ${d.web === "stopped" ? "중지됨" : "사용 중"}`,
      ];
      if (d.expires_on) lines.push(`• 만료일 ${v(d.expires_on)}`);
      return `*${v(d.hosting)}*${d.customer ? ` (${v(d.customer)})` : ""}\n\n${lines.join("\n")}`;
    }
    case "traffic_top":
      return d.rows.length
        ? `*오늘 트래픽 많은 순*\n\n${(d.rows as Data[]).map((r, n) => `${n + 1}. ${v(r.hosting)} · ${mb(r.traffic_today_mb)} / ${daily(r.traffic_limit_mb)}${r.blocked ? " · 차단됨" : ""}`).join("\n\n")}`
        : "오늘 트래픽 기록이 없습니다.";
    case "incidents": {
      const parts = [d.open.length ? list(`진행 중인 장애 ${d.open.length}건`, d.open.map(incidentLine)) : "진행 중인 장애가 없습니다."];
      if (d.recovered_24h.length) parts.push(list("최근 24시간에 복구된 장애", d.recovered_24h.map(incidentLine)));
      return parts.join("\n\n");
    }
    case "backups": {
      const lines = (d.servers as Data[]).map((s) => `• ${v(s.name)} · ${v(s.text)}${s.look ? " · 확인 필요" : ""}`);
      lines.push(d.manager_db ? `• MANAGER DB · ${v(d.manager_db.last_at)} (${v(d.manager_db.size_kb)}KB)` : "• MANAGER DB · 백업 파일 없음");
      return list("백업", lines);
    }
    case "recent_logs":
      return d.rows.length
        ? list("최근 기록", (d.rows as Data[]).map((r) => `• ${[r.at, r.target, r.what, r.result].filter((x) => x).map(v).join(" · ")} (${v(r.actor)})`))
        : "기록이 없습니다.";
    case "approvals":
      return d.rows.length
        ? list(`승인 대기 ${d.rows.length}건`, (d.rows as Data[]).map((r) => `• #${v(r.id)} ${v(r.summary)} (${v(r.expires_at)}까지)`))
        : "승인을 기다리는 요청이 없습니다.";
    default:
      return CAN_DO;
  }
}

export function refusalText(message: string | undefined, candidates: string[] | undefined): string {
  const base = message ? esc(message) : "MANAGER가 이 요청을 받지 않았습니다.";
  return candidates?.length ? `${base}\n\n후보: ${candidates.map(v).join(", ")}` : base;
}

export function requestCreated(b: { id: number; summary: string; approve_url: string }): string {
  return `*승인 요청을 만들었습니다* (#${v(b.id)})\n\n${v(b.summary)}\n\nMANAGER [승인]에서 확인하고 실행해 주세요. 24시간이 지나면 만료됩니다.\n\n<${b.approve_url}|승인 화면 열기>`;
}

/** The thread line for a finished request; null while it is still waiting or running. */
export function statusLine(b: { id: number; status: string; result: string | null }): string | null {
  const id = `#${v(b.id)}`;
  switch (b.status) {
    case "done": return `✅ ${id} 실행했습니다.${b.result ? ` ${v(b.result)}` : ""}`;
    case "failed": return `❌ ${id} ${b.result ? v(b.result) : "실행하지 못했습니다."}`;
    case "rejected": return `${id} 요청을 거절했습니다.`;
    case "expired": return `${id} 24시간 안에 승인되지 않아 만료되었습니다.`;
    case "void": return `${id} ${b.result ? v(b.result) : "대상이 바뀌어 요청이 취소되었습니다."}`;
    default: return null;
  }
}

export const CAN_DO = [
  "*#manager에서 할 수 있는 일*",
  "",
  "• 조회: 서버 상태, 호스팅 요약(아이디나 전체 도메인), 오늘 트래픽 많은 순, 장애, 백업, 최근 기록, 승인 대기",
  "• 승인 요청: 디스크·일 트래픽 한도 변경, 웹서비스 중지·재개, 장애 중인 서비스 재시작",
  "",
  "승인 요청은 MANAGER [승인]에서 대표가 실행해야 반영됩니다.",
].join("\n");

export const UNREACHABLE = "MANAGER에 닿지 못했습니다. 잠시 뒤 다시 물어봐 주세요.";
export const AI_DOWN = "AI가 응답하지 않았습니다(사용량 한도일 수 있습니다). 잠시 뒤 다시 물어봐 주세요.";
