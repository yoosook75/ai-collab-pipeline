/** GitHub webhook events → Slack thread updates, Jira moves and [병합] buttons. */
import { randomUUID } from "node:crypto";
import type { Project } from "../config.ts";
import type { RequestRow } from "../store.ts";
import { log, NOT_STARTED, type Deps } from "../deps.ts";
import { deployButton, esc, mergeButton, short, slackify } from "../messages.ts";

/** Waits between "is this a merged PR commit?" lookups after a push (GitHub indexes merges with a delay). */
export const timing = { pushRetryDelaysMs: [0, 3000, 7000, 10000] };

const JIRA_KEY = /\b([A-Z][A-Z0-9]+-\d+)\b/;

const isBot = (d: Deps, login: string | undefined) => login === d.cfg.githubBotLogin;

function findRequestForPr(d: Deps, p: Project, pr: any): RequestRow | undefined {
  const key = (String(pr.title ?? "").match(JIRA_KEY) ?? String(pr.head?.ref ?? "").toUpperCase().match(JIRA_KEY))?.[1];
  const byKey = key ? d.store.requestByJiraKey(key) : undefined;
  if (byKey && byKey.project === p.name) return byKey;
  const closes = String(pr.body ?? "").match(/(?:closes|fixes|resolves)\s+#(\d+)/i);
  return closes ? d.store.requestByIssue(p.name, Number(closes[1])) : undefined;
}

async function onPrOpened(d: Deps, p: Project, pr: any) {
  if (!isBot(d, pr.user?.login)) return;
  const r = findRequestForPr(d, p, pr);
  if (!r) return;
  d.store.updateRequest(r.id, { prNumber: pr.number, state: "pr_open" });
  await d.jira.transitionIfIn(r.jiraKey, [...NOT_STARTED, "진행 중"], "검토 중").catch((e) => log("지라 상태 이동 실패", e));
  await d.slack.post(r.channelId, r.threadTs, `*PR 올라옴* · <${pr.html_url}|#${pr.number} ${esc(String(pr.title ?? ""))}>\n\n검사 중이에요…`);
}

async function onPrSynchronize(d: Deps, p: Project, pr: any) {
  for (const b of d.store.buttonsForPr(p.name, pr.number, "merge")) {
    if (b.state !== "open") continue;
    d.store.setButtonState(b.actionId, "superseded");
    await d.slack.update(b.channelId, b.messageTs, `새 커밋이 올라와 다시 검사 중 (${short(pr.head?.sha)})`);
  }
}

/** PR+sha evaluations in flight: workflow_run and check_suite often arrive together for the same commit. */
const evaluating = new Set<string>();

/** Re-evaluates required checks for a PR head; posts [병합] or the failure once per sha. */
export async function evaluateChecks(d: Deps, p: Project, prNumber: number, sha: string) {
  const key = `${p.name}#${prNumber}@${sha}`;
  if (evaluating.has(key)) return;
  evaluating.add(key);
  try {
    await evaluateChecksOnce(d, p, prNumber, sha);
  } finally {
    evaluating.delete(key);
  }
}

async function evaluateChecksOnce(d: Deps, p: Project, prNumber: number, sha: string) {
  const r = d.store.requestByPr(p.name, prNumber);
  if (!r || r.state !== "pr_open") return;
  // one button per sha; a recorded failure may be overtaken by a later green re-run of the same sha
  const rows = d.store.buttonsForPr(p.name, prNumber, "merge").filter((b) => b.sha === sha);
  if (rows.some((b) => b.state !== "failed")) return;
  const failurePosted = rows.length > 0;
  const pr = await d.github.getPr(p.repo, prNumber);
  if (pr.state !== "open" || pr.headSha !== sha) return;
  const sum = await d.github.checks(p.repo, sha, p.requiredChecks);
  if (sum.state === "pending") return;

  const title = `${r.jiraKey} <${pr.htmlUrl}|#${pr.number}>`;
  if (sum.state === "failure") {
    if (failurePosted) return;
    const ts = await d.slack.post(r.channelId, r.threadTs, `*검사 실패* · ${title}\n\n수정이 필요해요.\n실패한 검사: ${sum.failed.join(", ")}`);
    d.store.addButton({ actionId: `merge-fail:${sha}:${prNumber}`, kind: "merge", project: p.name, requestId: r.id, prNumber, sha, state: "failed", channelId: r.channelId, messageTs: ts });
    return;
  }
  const actionId = `merge:${randomUUID()}`;
  const text = `*담당자 검토 요청* · ${title}\n\n자동 검사를 통과했어요.\n병합 전에 검토해 주세요. (${short(sha)})`;
  const ts = await d.slack.post(r.channelId, r.threadTs, text, mergeButton(actionId, text));
  d.store.addButton({ actionId, kind: "merge", project: p.name, requestId: r.id, prNumber, sha, state: "open", channelId: r.channelId, messageTs: ts });
}

async function onIssueComment(d: Deps, p: Project, payload: any) {
  if (payload.action !== "created" || !isBot(d, payload.comment?.user?.login)) return;
  const body = String(payload.comment?.body ?? "").trim();
  if (!body.startsWith("질문")) return; // AI questions start with "질문:"; progress comments are not relayed
  const r = d.store.requestByIssue(p.name, payload.issue?.number) ?? d.store.requestByPr(p.name, payload.issue?.number);
  if (!r) return;
  d.store.updateRequest(r.id, { state: "asking" });
  const question = esc(slackify(body.replace(/^질문\s*[:：]?\s*/, "")));
  await d.slack.post(r.channelId, r.threadTs, `*🙋 AI 질문* (${r.jiraKey})\n\n${question}\n\n_이 스레드에 답을 달아 주세요._`);
}

async function onWorkflowRun(d: Deps, p: Project, run: any) {
  if (run.name === "claude") {
    if (run.conclusion === "skipped") return;
    const n = Number(String(run.display_title ?? "").match(/#(\d+)/)?.[1]);
    const r = n ? (d.store.requestByIssue(p.name, n) ?? d.store.requestByPr(p.name, n)) : undefined;
    if (!r) return;
    if (run.conclusion === "success") {
      // finished without opening a PR or asking anything: say so, and let the next reply try again
      if (r.state === "started" && !r.prNumber) {
        d.store.updateRequest(r.id, { state: "failed" });
        await d.slack.post(r.channelId, r.threadTs, `*AI 작업이 끝났지만 PR이나 질문이 없어요* (${r.jiraKey})\n${run.html_url}\n\n이 스레드에 지시를 달면 다시 시도해요.`);
      }
      return;
    }
    // a failed run: a request with a PR stays on its PR, one without becomes retryable
    d.store.updateRequest(r.id, { state: r.prNumber ? "pr_open" : "failed" });
    await d.slack.post(r.channelId, r.threadTs, `*⚠️ AI 작업 실패* (${r.jiraKey})\n${run.html_url}\n\n이 스레드에 다시 지시를 달면 이어서 시도해요.`);
    return;
  }
  for (const pr of run.pull_requests ?? []) await evaluateChecks(d, p, pr.number, run.head_sha);
}

/** main moved: if it is a merged PR's merge commit, offer [배포 승인]; a direct push only gets a warning. */
async function onPush(d: Deps, p: Project, payload: any) {
  if (payload.ref !== "refs/heads/main" || payload.deleted || !/^[0-9a-f]{40}$/.test(String(payload.after))) return;
  const sha: string = payload.after;
  // GitHub links a merge commit to its PR a few seconds after the push; ask again before calling it a direct push
  let found = { ok: false, prNumbers: [] as number[] };
  for (const wait of timing.pushRetryDelaysMs) {
    if (wait) await new Promise((res) => setTimeout(res, wait));
    found = await d.github.isMergedPrCommit(p.repo, sha);
    if (found.ok) break;
  }
  if (!found.ok) {
    await d.slack.post(p.slackChannelId, null, `*⚠️ main 직접 푸시 감지* · ${p.name} ${short(sha)}\n\nPR을 거치지 않은 커밋이에요.\n그래서 배포 버튼을 만들지 않아요.`);
    return;
  }
  const { prNumbers } = found;
  const r = prNumbers.map((n) => d.store.requestByPr(p.name, n)).find(Boolean);
  const actionId = `deploy:${randomUUID()}`;
  const text = `*배포 대기* · ${p.name} ${short(sha)} (PR #${prNumbers.join(", #")})`;
  const ts = await d.slack.post(r ? r.channelId : p.slackChannelId, r ? r.threadTs : null, text, deployButton(actionId, sha, text));
  d.store.addButton({ actionId, kind: "deploy", project: p.name, requestId: r?.id ?? null, prNumber: prNumbers[0], sha, state: "open", channelId: r ? r.channelId : p.slackChannelId, messageTs: ts });
}

export async function onGithubEvent(d: Deps, event: string, payload: any, p: Project): Promise<void> {
  switch (event) {
    case "pull_request":
      if (payload.action === "opened" || payload.action === "reopened") return onPrOpened(d, p, payload.pull_request);
      if (payload.action === "synchronize") return onPrSynchronize(d, p, payload.pull_request);
      return;
    case "workflow_run":
      if (payload.action === "completed") return onWorkflowRun(d, p, payload.workflow_run);
      return;
    case "check_suite":
      if (payload.action === "completed") {
        for (const pr of payload.check_suite?.pull_requests ?? []) await evaluateChecks(d, p, pr.number, payload.check_suite.head_sha);
      }
      return;
    case "issue_comment":
      return onIssueComment(d, p, payload);
    case "push":
      return onPush(d, p, payload);
    default:
      return;
  }
}
