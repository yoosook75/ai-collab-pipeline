import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store, type ButtonRow } from "../src/store.ts";

const newReq = { project: "deskora", channelId: "C1", threadTs: "111.222", jiraKey: "DSK-1" };
const btn = (over: Partial<ButtonRow> = {}): ButtonRow => ({
  actionId: "merge:1", kind: "merge", project: "deskora", requestId: 1, prNumber: 6,
  sha: "a".repeat(40), state: "open", channelId: "C1", messageTs: "333.444", ...over,
});

describe("Store", () => {
  it("creates and finds request by thread, issue, jira key, pr", () => {
    const s = new Store(":memory:");
    const r = s.createRequest(newReq);
    expect(r.state).toBe("started");
    expect(r.issueNumber).toBeNull();
    s.updateRequest(r.id, { issueNumber: 4, prNumber: 6, state: "pr_open" });
    expect(s.requestByThread("C1", "111.222")?.id).toBe(r.id);
    expect(s.requestByIssue("deskora", 4)?.id).toBe(r.id);
    expect(s.requestByJiraKey("DSK-1")?.state).toBe("pr_open");
    expect(s.requestByPr("deskora", 6)?.jiraKey).toBe("DSK-1");
    expect(s.requestByPr("other", 6)).toBeUndefined();
  });

  it("claimButton is atomic: second claim returns undefined", () => {
    const s = new Store(":memory:");
    s.addButton(btn());
    expect(s.claimButton("merge:1")?.sha).toBe("a".repeat(40));
    expect(s.claimButton("merge:1")).toBeUndefined();
    expect(s.claimButton("nope")).toBeUndefined();
    s.setButtonState("merge:1", "open");
    expect(s.claimButton("merge:1")).toBeDefined();
  });

  it("survives reopen", () => {
    const path = join(mkdtempSync(join(tmpdir(), "store-")), "bot.sqlite");
    const a = new Store(path);
    const r = a.createRequest(newReq);
    a.addButton(btn({ requestId: r.id }));
    a.close();
    const b = new Store(path);
    expect(b.requestByThread("C1", "111.222")?.jiraKey).toBe("DSK-1");
    expect(b.claimButton("merge:1")?.requestId).toBe(r.id);
    b.close();
  });

  it("openDeployButtons lists only open deploy buttons of that project", () => {
    const s = new Store(":memory:");
    s.addButton(btn());
    s.addButton(btn({ actionId: "deploy:1", kind: "deploy" }));
    s.addButton(btn({ actionId: "deploy:2", kind: "deploy", state: "done" }));
    s.addButton(btn({ actionId: "deploy:3", kind: "deploy", project: "g7" }));
    expect(s.openDeployButtons("deskora").map((b) => b.actionId)).toEqual(["deploy:1"]);
  });
});
