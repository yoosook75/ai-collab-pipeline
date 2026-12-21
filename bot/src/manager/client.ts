import type { Intent } from "./intent.ts";

/** MANAGER's bot door (trueway-manager PR #96): POST /api/bot/query, POST /api/bot/requests, GET /api/bot/requests/{id}. */
export type SlackRef = { channel: string; thread_ts: string; user: string };

export type Result =
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  | { ok: true; body: any }
  | { ok: false; kind: "unreachable" }
  /** 429: MANAGER's per-minute limit; nothing is wrong, ask again later */
  | { ok: false; kind: "busy"; message: string }
  | { ok: false; kind: "refused"; message: string; candidates?: string[] };

export type ManagerClientLike = Pick<ManagerClient, "query" | "createRequest" | "status">;

const TIMEOUT_MS = 15_000;

export class ManagerClient {
  constructor(private apiUrl: string, private key: string, private fetchFn: typeof fetch = fetch) {}

  query(i: Intent & { args: Record<string, unknown> }, slack: SlackRef): Promise<Result> {
    return this.call("POST", "/api/bot/query", { intent: i.kind, args: i.args, slack });
  }

  createRequest(i: Intent & { args: Record<string, unknown> }, slack: SlackRef): Promise<Result> {
    return this.call("POST", "/api/bot/requests", { intent: i.kind, args: i.args, slack });
  }

  status(id: number): Promise<Result> {
    return this.call("GET", `/api/bot/requests/${encodeURIComponent(String(id))}`);
  }

  private async call(method: "GET" | "POST", path: string, body?: unknown): Promise<Result> {
    let res: Response;
    try {
      res = await this.fetchFn(this.apiUrl + path, {
        method,
        headers: { authorization: `Bearer ${this.key}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return { ok: false, kind: "unreachable" };
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data: any = await res.json().catch(() => null);
    if (res.ok) return { ok: true, body: data };
    if (res.status >= 500) return { ok: false, kind: "unreachable" };
    if (res.status === 401) return { ok: false, kind: "refused", message: "MANAGER가 봇 열쇠를 받지 않았습니다. 봇 열쇠를 확인해 주세요." };
    if (res.status === 429) return { ok: false, kind: "busy", message: typeof data?.message === "string" ? data.message : "요청이 너무 많습니다. 잠시 뒤 다시 말씀해 주세요." };
    if (res.status === 404 || typeof data?.message !== "string") return { ok: false, kind: "refused", message: "MANAGER에서 찾지 못했습니다." };
    const candidates = Array.isArray(data.candidates) ? data.candidates.map(String) : undefined;
    return { ok: false, kind: "refused", message: data.message, ...(candidates ? { candidates } : {}) };
  }
}
