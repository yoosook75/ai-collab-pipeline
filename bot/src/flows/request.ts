/** Slack mention → Jira ticket → GitHub issue → AI run; thread replies → answers or change requests. */
import { projectByChannel, type Project } from "../config.ts";
import type { RequestRow } from "../store.ts";
import { isAllowedSlackUser, log, type Deps } from "../deps.ts";
import { stripMention, summarize } from "../messages.ts";

export async function onMention(
  d: Deps,
  e: { channel: string; user: string; ts: string; threadTs?: string; text: string },
): Promise<void> {
  const p = projectByChannel(d.cfg, e.channel);
  if (!p) return;
  if (e.threadTs && e.threadTs !== e.ts) {
    return onThreadReply(d, { channel: e.channel, user: e.user, threadTs: e.threadTs, text: e.text });
  }
  if (!isAllowedSlackUser(d, e.user)) {
    await d.slack.ephemeral(e.channel, e.user, "작업 요청은 허용된 사람만 할 수 있어요.");
    return;
  }
  const text = stripMention(e.text);
  if (!text) {
    await d.slack.post(e.channel, e.ts, "무엇을 할지 함께 적어 주세요. 예: `@AI 장바구니 수량 버그 고쳐줘`");
    return;
  }
  await d.slack.post(e.channel, e.ts, "👀 접수했어요");

  let key: string;
  try {
    key = await d.jira.createIssue(p.jiraKey, summarize(text), `${text}\n\n(슬랙 #${p.name} 스레드 ${e.ts}에서 요청)`);
  } catch (err) {
    log("지라 티켓 생성 실패", err);
    await d.slack.post(e.channel, e.ts, `지라 티켓을 만들지 못했어요. 잠시 뒤 다시 요청해 주세요.\n> ${String((err as Error).message).slice(0, 200)}`);
    return;
  }
  const r = d.store.createRequest({ project: p.name, channelId: e.channel, threadTs: e.ts, jiraKey: key });
  await startRequest(d, p, r, text);
}

/** GitHub issue + AI dispatch + Jira 진행 중. Also used when work is handed over from Jira. */
export async function startRequest(d: Deps, p: Project, r: RequestRow, instruction: string): Promise<void> {
  const jiraUrl = d.jira.issueUrl(r.jiraKey);
  try {
    const issue = await d.github.createIssue(
      p.repo,
      `${r.jiraKey} ${summarize(instruction.split("\n")[0].trim())}`,
      `지라: ${jiraUrl}\n\n## 요청\n${instruction}\n\n_슬랙에서 맡긴 일입니다. 진행 상황은 슬랙 스레드로 전달됩니다._`,
    );
    d.store.updateRequest(r.id, { issueNumber: issue, state: "started" });
    await d.github.dispatch(p.repo, { issue, instruction, jiraKey: r.jiraKey });
    await d.jira.transitionIfIn(r.jiraKey, ["해야 할 일"], "진행 중").catch((e) => log("지라 상태 이동 실패", e));
    await d.slack.post(r.channelId, r.threadTs, `${r.jiraKey} 등록 · AI 작업 시작\n지라: ${jiraUrl}\nGitHub: https://github.com/${p.repo}/issues/${issue}`);
  } catch (err) {
    log("AI 작업 시작 실패", err);
    d.store.updateRequest(r.id, { state: "failed" });
    await d.slack.post(r.channelId, r.threadTs, `AI 작업을 시작하지 못했어요 (${r.jiraKey}).\n> ${String((err as Error).message).slice(0, 200)}`);
  }
}

export async function onThreadReply(
  d: Deps,
  e: { channel: string; user: string; threadTs: string; text: string },
): Promise<void> {
  const r = d.store.requestByThread(e.channel, e.threadTs);
  if (!r) return;
  const p = d.cfg.projects.find((x) => x.name === r.project);
  if (!p) return;
  if (!isAllowedSlackUser(d, e.user)) {
    await d.slack.ephemeral(e.channel, e.user, "이 요청에 답하거나 수정을 요청할 수 있는 사람이 아니에요.");
    return;
  }
  const text = stripMention(e.text);
  if (!text) return;

  if (r.state === "asking" && r.issueNumber) {
    await d.github.comment(p.repo, r.issueNumber, `**사용자 답변** (슬랙)\n\n${text}`);
    await d.github.dispatch(p.repo, { issue: r.issueNumber, instruction: `사용자 답변: ${text}`, jiraKey: r.jiraKey });
    d.store.updateRequest(r.id, { state: "started" });
    await d.slack.post(e.channel, e.threadTs, "답변 전달 · AI 작업 다시 시작");
    return;
  }
  if (r.state === "pr_open" && r.prNumber) {
    await d.github.comment(p.repo, r.prNumber, `**수정 요청** (슬랙)\n\n${text}`);
    await d.github.dispatch(p.repo, { issue: r.prNumber, instruction: `PR #${r.prNumber} 수정 요청: ${text}`, jiraKey: r.jiraKey });
    await d.slack.post(e.channel, e.threadTs, "수정 작업 시작");
    return;
  }
  if (r.state === "started") {
    await d.slack.ephemeral(e.channel, e.user, "AI가 작업 중이에요. PR이 올라오면 이 스레드에서 수정을 요청할 수 있어요.");
    return;
  }
  await d.slack.ephemeral(e.channel, e.user, "이 요청은 끝났어요. 새 요청은 채널에 `@AI`로 해 주세요.");
}
