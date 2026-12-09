/** [병합] and [배포 승인]. Every press re-checks who, which commit and which checks — the button itself proves nothing. */
import type { Project } from "../config.ts";
import type { ButtonRow } from "../store.ts";
import { isAllowedSlackUser, log, type Deps } from "../deps.ts";
import { deployButton, doneBlocks, short } from "../messages.ts";

type Press = { actionId: string; user: string; channel: string; messageTs: string };

/** Set once the irreversible step (merge / deploy) has run; after that nothing may re-open the button. */
type Stage = { committed: boolean };

const nowKst = () =>
  new Date().toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** Follow-up Slack/Jira calls after the fact: a failure is logged, never allowed to undo or stop the rest. */
const safe = (what: string, p: Promise<unknown>) => p.catch((e) => log(`${what} 실패`, e));

const deployWaitingText = (p: Project, b: ButtonRow) => `배포 대기 · ${p.name} ${short(b.sha)}${b.prNumber ? ` (PR #${b.prNumber})` : ""}`;

export async function onButton(d: Deps, e: Press): Promise<void> {
  const b = d.store.claimButton(e.actionId);
  if (!b) {
    await d.slack.ephemeral(e.channel, e.user, "이미 처리됐거나 더 이상 쓸 수 없는 버튼이에요.");
    return;
  }
  const p = d.cfg.projects.find((x) => x.name === b.project);
  if (!p) {
    d.store.setButtonState(b.actionId, "failed");
    return;
  }
  if (!isAllowedSlackUser(d, e.user)) {
    d.store.setButtonState(b.actionId, "open");
    await d.slack.ephemeral(e.channel, e.user, "이 버튼은 허용된 사람만 누를 수 있어요.");
    return;
  }
  const stage: Stage = { committed: false };
  try {
    if (b.kind === "merge") await onMerge(d, p, b, e, stage);
    else await onDeploy(d, p, b, e, stage);
  } catch (err) {
    log(`${b.kind} 버튼 처리 실패`, err);
    if (stage.committed) return; // merge/deploy already happened: never offer it again
    d.store.setButtonState(b.actionId, "open");
    if (b.kind === "deploy") {
      // the deploy flow may already have replaced the button with "배포 중"; put it back
      const text = deployWaitingText(p, b);
      await safe("배포 버튼 복구", d.slack.update(b.channelId, b.messageTs, text, deployButton(b.actionId, b.sha, text)));
    }
    await safe("오류 안내", d.slack.ephemeral(e.channel, e.user, `처리 중 오류가 났어요. 다시 눌러 주세요.\n> ${String((err as Error).message).slice(0, 200)}`));
  }
}

async function onMerge(d: Deps, p: Project, b: ButtonRow, e: Press, stage: Stage) {
  const refuse = async (why: string, state: ButtonRow["state"] = "open") => {
    d.store.setButtonState(b.actionId, state);
    await d.slack.ephemeral(e.channel, e.user, `병합하지 않았어요: ${why}`);
  };
  const pr = await d.github.getPr(p.repo, b.prNumber!);
  if (pr.state !== "open" || pr.merged) return refuse("PR이 이미 닫혔거나 병합됐어요.", "failed");
  if (pr.headSha !== b.sha) {
    await d.slack.update(b.channelId, b.messageTs, `새 커밋이 올라와 이 버튼은 끝났어요 (${short(b.sha)} → ${short(pr.headSha)}). 검사가 끝나면 새 버튼이 와요.`, doneBlocks("새 커밋이 올라와 이 버튼은 끝났어요."));
    return refuse("버튼을 만든 뒤 새 커밋이 올라왔어요.", "superseded");
  }
  const checks = await d.github.checks(p.repo, b.sha, p.requiredChecks);
  if (checks.state === "pending") return refuse("검사가 아직 끝나지 않았어요.");
  if (checks.state === "failure") return refuse(`실패한 검사가 있어요: ${checks.failed.join(", ")}`);

  const m = await d.github.merge(p.repo, pr.number, b.sha);
  if (!m.merged) return refuse(`GitHub가 병합을 거절했어요: ${m.message}`);

  // merged: record first, then tell people
  stage.committed = true;
  d.store.setButtonState(b.actionId, "done");
  const r = d.store.requestByPr(p.name, pr.number);
  if (r) d.store.updateRequest(r.id, { state: "merged" });
  const text = `병합됨 · <@${e.user}> · ${nowKst()} · <${pr.htmlUrl}|#${pr.number}>`;
  await safe("병합 메시지 갱신", d.slack.update(b.channelId, b.messageTs, text, doneBlocks(text)));
  // any other [병합] still showing for this PR is now meaningless
  for (const other of d.store.buttonsForPr(p.name, pr.number, "merge")) {
    if (other.actionId === b.actionId || other.state !== "open") continue;
    d.store.setButtonState(other.actionId, "superseded");
    await safe("다른 병합 버튼 정리", d.slack.update(other.channelId, other.messageTs, "이미 병합됨", doneBlocks("이미 병합됨")));
  }
}

const INCLUDED = (sha: string) => `이미 배포에 포함됨 · ${short(sha)}`;

async function onDeploy(d: Deps, p: Project, b: ButtonRow, e: Press, stage: Stage) {
  const r = b.requestId ? d.store.requestByPr(p.name, b.prNumber ?? -1) ?? undefined : undefined;
  const thread = r ? r.threadTs : b.messageTs;
  const say = (text: string) => safe("배포 결과 알림", d.slack.post(b.channelId, thread, text));
  const finishButton = async (state: ButtonRow["state"], text: string) => {
    d.store.setButtonState(b.actionId, state);
    await safe("배포 버튼 갱신", d.slack.update(b.channelId, b.messageTs, text, doneBlocks(text)));
  };

  // 배포 직전 재확인: PR로 병합된 커밋이어야 함 (main 우회 푸시 방지)
  const merged = await d.github.isMergedPrCommit(p.repo, b.sha);
  if (!merged.ok) {
    await finishButton("failed", `배포 안 함 · ${short(b.sha)}는 PR 병합 커밋이 아니에요`);
    await d.slack.ephemeral(e.channel, e.user, "PR로 병합된 커밋이 아니라 배포하지 않았어요.");
    return;
  }

  // before the deploy: errors here re-open the button (onButton's catch puts it back)
  const busyText = `배포 중 · ${p.name} ${short(b.sha)} · <@${e.user}>`;
  await d.slack.update(b.channelId, b.messageTs, busyText, doneBlocks(busyText));
  await d.slack.post(b.channelId, thread, `배포 시작 · ${p.name} ${short(b.sha)}`);

  const out = await d.deployer.deploy(p.deployProject, b.sha);
  if (out.result === "busy") {
    // nothing ran: offer the same button again
    d.store.setButtonState(b.actionId, "open");
    const text = deployWaitingText(p, b);
    await safe("배포 버튼 복구", d.slack.update(b.channelId, b.messageTs, text, deployButton(b.actionId, b.sha, text)));
    await safe("안내", d.slack.ephemeral(e.channel, e.user, "다른 배포 진행 중이에요. 잠시 뒤 다시 눌러 주세요."));
    return;
  }
  stage.committed = true;

  switch (out.result) {
    case "deployed": {
      d.store.setButtonState(b.actionId, "done");
      await completeIncluded(d, p, out.previous, b);
      await supersedeOlder(d, p, b);
      await finishButton("done", `배포 완료 · ${p.name} ${short(b.sha)} · <@${e.user}> · ${nowKst()}`);
      await say(`*배포 완료* · ${p.name} ${short(b.sha)}\n${p.siteUrl}`);
      return;
    }
    case "already_deployed":
    case "stale":
      await finishButton("superseded", INCLUDED(b.sha));
      return;
    case "rejected":
    case "preflight_failed":
    case "build_failed":
      await finishButton("failed", `배포 안 됨 · ${short(b.sha)} (${out.result})`);
      await say(`*배포 안 됨* (${out.result})\n사이트는 그대로예요.\n\n> ${out.detail}`);
      return;
    case "rolled_back":
      await finishButton("failed", `배포 실패 · 되돌림 완료 · ${short(b.sha)}`);
      await say(`*배포 실패 → 이전 버전으로 되돌렸어요*\n사이트는 정상이에요.\n\n> ${out.detail}`);
      return;
    default: // rollback_failed, interrupted, unreachable
      await finishButton("failed", `배포 실패 · ${short(b.sha)} (${out.result})`);
      await say(`*🚨 바로 확인 필요* · 배포 결과 ${out.result}\n\n> ${out.detail}`);
  }
}

/** Every merged PR that went out with this deploy: request → deployed, Jira 검토 중 → 완료. */
async function completeIncluded(d: Deps, p: Project, previous: string | null, b: ButtonRow) {
  let prs: number[] = [];
  try {
    prs = await d.github.prsInRange(p.repo, previous, b.sha);
  } catch (err) {
    log("배포 포함 PR 조회 실패", err);
  }
  if (b.prNumber && !prs.includes(b.prNumber)) prs.push(b.prNumber);
  for (const n of prs) {
    const r = d.store.requestByPr(p.name, n);
    if (!r || r.state === "deployed") continue;
    d.store.updateRequest(r.id, { state: "deployed" });
    await safe("지라 완료 이동", d.jira.transitionIfIn(r.jiraKey, ["검토 중"], "완료"));
    if (r.threadTs !== b.messageTs && r.id !== b.requestId) {
      await safe("포함 알림", d.slack.post(r.channelId, r.threadTs, `배포에 포함됨 · ${p.name} ${short(b.sha)}`));
    }
  }
}

/** Deploy buttons created before this one point at older main commits; they are now part of what is live. */
async function supersedeOlder(d: Deps, p: Project, b: ButtonRow) {
  for (const old of d.store.openDeployButtonsBefore(p.name, b.actionId)) {
    d.store.setButtonState(old.actionId, "superseded");
    const text = INCLUDED(old.sha);
    await safe("이전 배포 버튼 정리", d.slack.update(old.channelId, old.messageTs, text, doneBlocks(text)));
  }
}
