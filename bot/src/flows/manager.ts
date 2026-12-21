/**
 * #manager (spec 2026-12-21-manager-slack-ai): a mention → the AI turns it into one intent → MANAGER answers a lookup
 * or makes an approval request. Thread replies are not read. The message text is never logged.
 */
import { log, type Deps } from "../deps.ts";
import { stripMention } from "../messages.ts";
import { askIntent } from "../manager/ai.ts";
import { isChange } from "../manager/intent.ts";
import { AI_DOWN, CAN_DO, refusalText, replyFor, requestCreated, UNREACHABLE } from "../manager/replies.ts";

export async function onManagerMention(
  d: Deps,
  e: { channel: string; user: string; ts: string; threadTs?: string; text: string },
): Promise<void> {
  const m = d.cfg.manager;
  if (!m) return;
  if (!d.store.markSeen(`${e.channel}:${e.ts}`)) return;
  if (e.threadTs && e.threadTs !== e.ts) {
    if (m.allowedUsers.includes(e.user)) {
      await d.slack.ephemeral(e.channel, e.user, "스레드 안의 말은 읽지 않습니다. 채널에 새 메시지로 @ai 를 불러 주세요.");
    }
    return;
  }
  if (!m.allowedUsers.includes(e.user)) {
    await d.slack.ephemeral(e.channel, e.user, "MANAGER 일은 허용된 사람만 시킬 수 있어요.");
    return;
  }
  const text = stripMention(e.text);
  if (!text) {
    await d.slack.post(e.channel, e.ts, CAN_DO);
    return;
  }
  await d.slack.post(e.channel, e.ts, "확인 중입니다…");
  const say = (t: string) => d.slack.post(e.channel, e.ts, t);
  if (!d.manager || !d.cfg.secrets.claudeOauthToken) {
    await say(UNREACHABLE);
    return;
  }
  try {
    const intent = await askIntent(text, m, d.cfg.secrets.claudeOauthToken, d.manager.run);
    if ("error" in intent) {
      log(`#manager AI 단계 실패: ${intent.error}`);
      await say(AI_DOWN);
      return;
    }
    if (intent.kind === "unknown") {
      await say(`요청을 알아듣지 못했습니다.\n\n${CAN_DO}`);
      return;
    }
    const slack = { channel: e.channel, thread_ts: e.ts, user: e.user };
    if (isChange(intent)) {
      const r = await d.manager.client.createRequest(intent, slack);
      if (r.ok) {
        d.store.addManagerRequest(Number(r.body.id), e.channel, e.ts);
        await say(requestCreated(r.body));
      } else if (r.kind === "unreachable") {
        await say("MANAGER에 닿지 못해 승인 요청을 만들지 않았습니다. 잠시 뒤 다시 말씀해 주세요.");
      } else if (r.kind === "busy") {
        await say(refusalText(r.message, undefined));
      } else {
        await say(refusalText(r.message, r.candidates));
      }
      return;
    }
    const r = await d.manager.client.query(intent, slack);
    if (r.ok) await say(replyFor(intent.kind, r.body.data));
    else if (r.kind === "unreachable") await say(UNREACHABLE);
    else if (r.kind === "busy") await say(refusalText(r.message, undefined));
    else await say(refusalText(r.message, r.candidates));
  } catch (err) {
    log(`#manager 처리 실패: ${(err as Error).name}`);
    await say(UNREACHABLE).catch(() => {});
  }
}
