import { describe, it, expect } from "vitest";
import { onJiraEvent } from "../src/flows/jira-events.ts";
import { makeDeps } from "./fakes.ts";

const assigned = (over: { to?: string; by?: string; key?: string } = {}) => ({
  webhookEvent: "jira:issue_updated",
  user: { accountId: over.by ?? "acc-work" },
  issue: {
    key: over.key ?? "DSK-7",
    fields: {
      summary: "상품 목록 정렬 추가",
      description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "가격 낮은 순 정렬" }] }] },
    },
  },
  changelog: { items: [{ field: "assignee", fieldId: "assignee", to: over.to ?? "acc-ai" }] },
});

async function ctxWithTicket(key = "DSK-7") {
  const ctx = makeDeps();
  ctx.jira.issues.set(key, { summary: "상품 목록 정렬 추가", status: "해야 할 일", assignee: "acc-ai" });
  return ctx;
}

describe("onJiraEvent", () => {
  it("assigning to ai account starts request with new slack thread", async () => {
    const { deps, slack, github, store, jira } = await ctxWithTicket();
    await onJiraEvent(deps, assigned());
    const top = slack.posts[0];
    expect(top.threadTs).toBeNull();
    expect(top.channel).toBe("C1");
    expect(top.text).toContain("*지라에서 맡긴 일* · DSK-7 상품 목록 정렬 추가");
    const r = store.requestByJiraKey("DSK-7")!;
    expect(r.threadTs).toBe(top.ts);
    expect(github.issues[0].title).toBe("DSK-7 상품 목록 정렬 추가");
    expect(github.dispatches[0].payload.instruction).toContain("가격 낮은 순 정렬");
    expect(jira.status("DSK-7")).toBe("진행 중");
    expect(slack.posts.at(-1)!.threadTs).toBe(top.ts);
  });

  it("assignment by non-allowed account ignored", async () => {
    const { deps, slack, github } = await ctxWithTicket();
    await onJiraEvent(deps, assigned({ by: "acc-stranger" }));
    expect(slack.posts).toEqual([]);
    expect(github.issues).toEqual([]);
  });

  it("assignment to someone else ignored", async () => {
    const { deps, slack } = await ctxWithTicket();
    await onJiraEvent(deps, assigned({ to: "acc-work" }));
    expect(slack.posts).toEqual([]);
  });

  it("second assignment of same ticket ignored", async () => {
    const { deps, github } = await ctxWithTicket();
    await onJiraEvent(deps, assigned());
    await onJiraEvent(deps, assigned());
    expect(github.issues).toHaveLength(1);
  });

  it("ticket of an unmapped project or other events ignored", async () => {
    const { deps, slack } = await ctxWithTicket("ZZZ-1");
    await onJiraEvent(deps, assigned({ key: "ZZZ-1" }));
    await onJiraEvent(deps, { webhookEvent: "jira:issue_created", issue: { key: "DSK-8" } });
    await onJiraEvent(deps, {});
    expect(slack.posts).toEqual([]);
  });
});
