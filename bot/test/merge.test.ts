import { describe, it, expect } from "vitest";
import { onMention } from "../src/flows/request.ts";
import { onGithubEvent } from "../src/flows/github-events.ts";
import { onButton } from "../src/flows/buttons.ts";
import { makeDeps, ME, PROJECT, BOT_LOGIN, SHA1, SHA2 } from "./fakes.ts";

/** A request whose PR #6 passed checks at SHA1 and got a [병합] button. */
async function withMergeButton() {
  const ctx = makeDeps();
  await onMention(ctx.deps, { channel: "C1", user: ME, ts: "500.000", text: "<@UBOT> 장바구니 버그" });
  await onGithubEvent(ctx.deps, "pull_request", { action: "opened", pull_request: { number: 6, title: "DSK-1 수정", head: { ref: "claude/DSK-1-x", sha: SHA1 }, user: { login: BOT_LOGIN }, html_url: "u", body: "" } }, PROJECT);
  ctx.github.setPr(6, { headSha: SHA1 });
  await onGithubEvent(ctx.deps, "workflow_run", { action: "completed", workflow_run: { name: "ci", head_sha: SHA1, pull_requests: [{ number: 6 }] } }, PROJECT);
  const button = ctx.store.buttonsForPr("deskora", 6, "merge").find((b) => b.state === "open")!;
  const press = (user = ME, actionId = button.actionId) => onButton(ctx.deps, { actionId, user, channel: "C1", messageTs: button.messageTs });
  return { ...ctx, button, press };
}

describe("[병합]", () => {
  it("merges at the button's sha and marks the request merged", async () => {
    const { github, store, slack, press, button } = await withMergeButton();
    await press();
    expect(github.merges).toEqual([{ pr: 6, sha: SHA1 }]);
    expect(store.requestByPr("deskora", 6)!.state).toBe("merged");
    expect(store.button(button.actionId)!.state).toBe("done");
    expect(slack.updates.at(-1)).toMatchObject({ ts: button.messageTs });
    expect(slack.updates.at(-1)!.text).toMatch(/병합됨 · <@U_ME>/);
  });

  it("merge twice merges once", async () => {
    const { github, slack, press } = await withMergeButton();
    await Promise.all([press(), press()]);
    await press();
    expect(github.merges).toHaveLength(1);
    expect(slack.ephemerals.filter((e) => /이미 처리/.test(e.text)).length).toBe(2);
  });

  it("other user cannot merge (button stays open)", async () => {
    const { github, store, slack, press, button } = await withMergeButton();
    await press("U_OTHER");
    expect(github.merges).toEqual([]);
    expect(store.button(button.actionId)!.state).toBe("open");
    expect(slack.ephemerals.at(-1)!.user).toBe("U_OTHER");
  });

  it("head moved since button → refused, superseded", async () => {
    const { github, store, press, button } = await withMergeButton();
    github.setPr(6, { headSha: SHA2 });
    await press();
    expect(github.merges).toEqual([]);
    expect(store.button(button.actionId)!.state).toBe("superseded");
  });

  it("checks pending or failed → refused, stays open", async () => {
    const { github, store, slack, press, button } = await withMergeButton();
    github.checkResult = { state: "pending", failed: [] };
    await press();
    github.checkResult = { state: "failure", failed: ["server-tests"] };
    await press();
    expect(github.merges).toEqual([]);
    expect(store.button(button.actionId)!.state).toBe("open");
    expect(slack.ephemerals.at(-1)!.text).toContain("server-tests");
  });

  it("closed pr → refused", async () => {
    const { github, store, press, button } = await withMergeButton();
    github.setPr(6, { headSha: SHA1, state: "closed" });
    await press();
    expect(github.merges).toEqual([]);
    expect(store.button(button.actionId)!.state).not.toBe("open");
  });

  it("unknown action id is rejected politely", async () => {
    const { github, slack, press } = await withMergeButton();
    await press(ME, "merge:does-not-exist");
    expect(github.merges).toEqual([]);
    expect(slack.ephemerals.at(-1)!.text).toMatch(/이미 처리|쓸 수 없/);
  });

  it("merge api failure → button open again, reason shown", async () => {
    const { github, store, slack, press, button } = await withMergeButton();
    github.mergeResult = { merged: false, sha: null, message: "Base branch was modified" };
    await press();
    expect(store.button(button.actionId)!.state).toBe("open");
    expect(slack.ephemerals.at(-1)!.text).toContain("Base branch was modified");
    expect(store.requestByPr("deskora", 6)!.state).toBe("pr_open");
  });
});
