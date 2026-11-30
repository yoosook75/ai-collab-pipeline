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

// [배포 승인] — implemented in Task 7.
async function onDeploy(d: Deps, _p: Project, b: ButtonRow, e: Press) {
  d.store.setButtonState(b.actionId, "open");
  await d.slack.ephemeral(e.channel, e.user, "배포 버튼은 아직 준비 중이에요.");
}
