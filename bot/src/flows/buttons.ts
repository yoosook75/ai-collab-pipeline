/** [병합] and [배포 승인]. Every press re-checks who, which commit and which checks — the button itself proves nothing. */
import type { Project } from "../config.ts";
import type { ButtonRow } from "../store.ts";
import { isAllowedSlackUser, log, type Deps } from "../deps.ts";
import { doneBlocks, short } from "../messages.ts";

type Press = { actionId: string; user: string; channel: string; messageTs: string };

const nowKst = () =>
  new Date().toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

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
  try {
    if (b.kind === "merge") await onMerge(d, p, b, e);
    else await onDeploy(d, p, b, e);
  } catch (err) {
    log(`${b.kind} 버튼 처리 실패`, err);
    d.store.setButtonState(b.actionId, "open");
    await d.slack.ephemeral(e.channel, e.user, `처리 중 오류가 났어요. 다시 눌러 주세요.\n> ${String((err as Error).message).slice(0, 200)}`);
  }
}

async function onMerge(d: Deps, p: Project, b: ButtonRow, e: Press) {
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

  const text = `병합됨 · <@${e.user}> · ${nowKst()} · <${pr.htmlUrl}|#${pr.number}>`;
  await d.slack.update(b.channelId, b.messageTs, text, doneBlocks(text));
  const r = d.store.requestByPr(p.name, pr.number);
  if (r) d.store.updateRequest(r.id, { state: "merged" });
}

const INCLUDED = (sha: string) => `이미 배포에 포함됨 · ${short(sha)}`;

async function onDeploy(d: Deps, p: Project, b: ButtonRow, e: Press) {
  const r = b.requestId ? d.store.requestByPr(p.name, b.prNumber ?? -1) ?? undefined : undefined;
  const thread = r ? r.threadTs : b.messageTs;
  const say = (text: string) => d.slack.post(b.channelId, thread, text);
  const finishButton = async (state: ButtonRow["state"], text: string) => {
    d.store.setButtonState(b.actionId, state);
    await d.slack.update(b.channelId, b.messageTs, text, doneBlocks(text));
  };

  // 배포 직전 재확인: PR로 병합된 커밋이어야 함 (main 우회 푸시 방지)
  const merged = await d.github.isMergedPrCommit(p.repo, b.sha);
  if (!merged.ok) {
    await finishButton("failed", `배포 안 함 · ${short(b.sha)}는 PR 병합 커밋이 아니에요`);
    await d.slack.ephemeral(e.channel, e.user, "PR로 병합된 커밋이 아니라 배포하지 않았어요.");
    return;
  }

  await d.slack.update(b.channelId, b.messageTs, `배포 중 · ${p.name} ${short(b.sha)} · <@${e.user}>`, doneBlocks(`배포 중 · ${p.name} ${short(b.sha)} · <@${e.user}>`));
  await say(`배포 시작 · ${p.name} ${short(b.sha)}`);
  const out = await d.deployer.deploy(p.deployProject, b.sha);

  switch (out.result) {
    case "deployed": {
      await finishButton("done", `배포 완료 · ${p.name} ${short(b.sha)} · <@${e.user}> · ${nowKst()}`);
      await say(`배포 완료 · ${p.name} ${short(b.sha)} · ${p.siteUrl}`);
      await completeIncluded(d, p, out.previous, b);
      await supersedeOlder(d, p, b);
      return;
    }
    case "already_deployed":
    case "stale":
      await finishButton("superseded", INCLUDED(b.sha));
      return;
    case "busy":
      d.store.setButtonState(b.actionId, "open");
      await d.slack.update(b.channelId, b.messageTs, `배포 대기 · ${p.name} ${short(b.sha)}`);
      await d.slack.ephemeral(e.channel, e.user, "다른 배포 진행 중이에요. 잠시 뒤 다시 눌러 주세요.");
      return;
    case "rejected":
    case "preflight_failed":
    case "build_failed":
      await finishButton("failed", `배포 안 됨 · ${short(b.sha)} (${out.result})`);
      await say(`배포 안 됨 (${out.result}) · 사이트는 그대로예요.\n> ${out.detail}`);
      return;
    case "rolled_back":
      await finishButton("failed", `배포 실패 · 되돌림 완료 · ${short(b.sha)}`);
      await say(`배포 실패 → 이전 버전으로 되돌렸어요. 사이트는 정상이에요.\n> ${out.detail}`);
      return;
    default: // rollback_failed, interrupted, unreachable
      await finishButton("failed", `배포 실패 · ${short(b.sha)} (${out.result})`);
      await say(`🚨 바로 확인 필요 · 배포 결과 ${out.result}\n> ${out.detail}`);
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
    await d.jira.transitionIfIn(r.jiraKey, ["검토 중"], "완료").catch((err) => log("지라 완료 이동 실패", err));
    if (r.threadTs !== b.messageTs && r.id !== b.requestId) await d.slack.post(r.channelId, r.threadTs, `배포에 포함됨 · ${p.name} ${short(b.sha)}`);
  }
}

/** Deploy buttons created before this one point at older main commits; they are now part of what is live. */
async function supersedeOlder(d: Deps, p: Project, b: ButtonRow) {
  for (const old of d.store.openDeployButtonsBefore(p.name, b.actionId)) {
    d.store.setButtonState(old.actionId, "superseded");
    const text = INCLUDED(old.sha);
    await d.slack.update(old.channelId, old.messageTs, text, doneBlocks(text));
  }
}
