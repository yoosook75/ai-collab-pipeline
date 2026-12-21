/**
 * The one fixed format the AI may answer with (spec 2026-12-21-manager-slack-ai §5-1). Anything off it — an unknown
 * kind, an extra key, a wrong type, a value out of range — is "unknown", and nothing goes to MANAGER.
 */
export const LOOKUPS = ["server_status", "hosting_summary", "traffic_top", "incidents", "backups", "recent_logs", "approvals"] as const;
export const CHANGES = ["set_limits", "web_service", "restart_service"] as const;
export const KINDS = [...LOOKUPS, ...CHANGES] as const;
export const SERVICES = ["php8.5-fpm", "nginx", "apache2", "mariadb"] as const;

export type LookupKind = (typeof LOOKUPS)[number];
export type ChangeKind = (typeof CHANGES)[number];
export type Intent =
  | { kind: LookupKind | ChangeKind; args: Record<string, string | number> }
  | { kind: "unknown"; reason: string };

type Check = (v: unknown) => boolean;
const name: Check = (v) => typeof v === "string" && v.trim() !== "" && v.length <= 253;
const int = (min: number, max: number): Check => (v) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const oneOf = (list: readonly string[]): Check => (v) => typeof v === "string" && list.includes(v);

/** kind → arg → [check, required] */
const ARGS: Record<LookupKind | ChangeKind, Record<string, [Check, boolean]>> = {
  server_status: {},
  hosting_summary: { hosting: [name, true] },
  traffic_top: { count: [int(1, 20), false] },
  incidents: {},
  backups: {},
  recent_logs: { count: [int(1, 20), false], hosting: [name, false] },
  approvals: {},
  set_limits: { hosting: [name, true], disk_mb: [int(1, 1_000_000), false], bw_mb: [int(1, 1_000_000), false] },
  web_service: { hosting: [name, true], action: [oneOf(["stop", "start"]), true] },
  restart_service: { server: [(v) => typeof v === "string" && v.trim() !== "" && v.length <= 50, true], service: [oneOf(SERVICES), true] },
};

const unknown = (reason: string): Intent => ({ kind: "unknown", reason });

function firstObject(raw: string): unknown {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(text);
}

export function parseIntent(raw: string): Intent {
  let v: unknown;
  try {
    v = firstObject(raw);
  } catch {
    return unknown("형식이 아님");
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return unknown("형식이 아님");
  const o = v as Record<string, unknown>;
  if (o.kind === "unknown") {
    return Object.keys(o).every((k) => k === "kind" || k === "reason") ? unknown(typeof o.reason === "string" ? o.reason.slice(0, 200) : "") : unknown("형식이 아님");
  }
  if (typeof o.kind !== "string" || !(o.kind in ARGS)) return unknown("모르는 종류");
  if (Object.keys(o).some((k) => k !== "kind" && k !== "args")) return unknown("형식이 아님");
  const args = o.args;
  if (typeof args !== "object" || args === null || Array.isArray(args)) return unknown("형식이 아님");
  const spec = ARGS[o.kind as LookupKind | ChangeKind];
  const a = args as Record<string, unknown>;
  for (const k of Object.keys(a)) if (!(k in spec)) return unknown("모르는 값");
  for (const [k, [check, required]] of Object.entries(spec)) {
    if (a[k] === undefined) {
      if (required) return unknown("값이 빠짐");
    } else if (!check(a[k])) return unknown("값이 맞지 않음");
  }
  if (o.kind === "set_limits" && a.disk_mb === undefined && a.bw_mb === undefined) return unknown("값이 빠짐");
  return { kind: o.kind as LookupKind | ChangeKind, args: a as Record<string, string | number> };
}

export function isChange(i: Intent): boolean {
  return (CHANGES as readonly string[]).includes(i.kind);
}
