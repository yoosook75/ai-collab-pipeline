/**
 * Follows the approval requests the bot made (spec 2026-12-21-manager-slack-ai §4-4): every 30 seconds it asks MANAGER
 * for each open one and tells the thread once it is done, failed, rejected, expired or void. MANAGER holds no Slack token.
 * The list lives in SQLite, so a restart picks up where it left off. It stops following a request, and says so once,
 * after an hour without an answer or once the request is older than MAX_AGE_MS (approval requests expire after 24h).
 * MANAGER's rate limit (busy) only means "ask again next round".
 */
import { log, type Deps } from "../deps.ts";
import type { ManagerRequestRow } from "../store.ts";
import { statusLine } from "./replies.ts";

export const POLL_MS = 30_000;
export const GIVE_UP_MS = 60 * 60_000;
export const MAX_AGE_MS = 25 * 60 * 60_000;

const FINAL = new Set(["done", "failed", "rejected", "expired", "void"]);

async function close(d: Deps, r: ManagerRequestRow, line: string | null, now: Date): Promise<void> {
  try {
    if (line) await d.slack.post(r.channelId, r.threadTs, line);
    d.store.updateManagerRequest(r.managerId, { state: "closed" });
  } catch (e) {
    log("#manager 결과 알림 실패", e);
    // a thread that can no longer be posted to is not followed forever
    if (now.getTime() - new Date(r.createdAt).getTime() >= MAX_AGE_MS) d.store.updateManagerRequest(r.managerId, { state: "closed" });
  }
}

const giveUp = (id: number) => `#${id} 결과를 확인하지 못했습니다. MANAGER [승인]에서 봐 주세요.`;

export async function pollOnce(d: Deps, now = new Date()): Promise<void> {
  if (!d.manager) return;
  for (const r of d.store.openManagerRequests()) {
    const res = await d.manager.client.status(r.managerId).catch(() => ({ ok: false as const, kind: "unreachable" as const }));
    const tooOld = now.getTime() - new Date(r.createdAt).getTime() >= MAX_AGE_MS;
    if (res.ok && FINAL.has(String(res.body?.status))) {
      await close(d, r, statusLine({ id: r.managerId, status: String(res.body.status), result: res.body.result ?? null }), now);
      continue;
    }
    if (tooOld) {
      await close(d, r, giveUp(r.managerId), now);
      continue;
    }
    if (res.ok) {
      if (r.firstFailAt) d.store.updateManagerRequest(r.managerId, { firstFailAt: null });
      continue;
    }
    if (res.kind === "busy") continue;
    const since = r.firstFailAt ? new Date(r.firstFailAt) : now;
    if (!r.firstFailAt) d.store.updateManagerRequest(r.managerId, { firstFailAt: now.toISOString() });
    if (now.getTime() - since.getTime() >= GIVE_UP_MS) await close(d, r, giveUp(r.managerId), now);
  }
}

/** Starts the 30-second loop; one round at a time. Returns a stop function. */
export function startPoller(d: Deps): () => void {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    pollOnce(d).catch((e) => log("#manager 결과 확인 실패", e)).finally(() => { busy = false; });
  }, POLL_MS);
  return () => clearInterval(timer);
}
