import { describe, it, expect } from "vitest";
import { buildApp, webhookHandlers, type BoltLike } from "../src/main.ts";
import { makeDeps, ME, PROJECT, BOT_LOGIN, SHA1 } from "./fakes.ts";

function fakeBolt() {
  const events = new Map<string, (args: any) => Promise<void>>();
  const actions: { pattern: RegExp; fn: (args: any) => Promise<void> }[] = [];
  const app: BoltLike = {
    event: (name: string, fn: any) => void events.set(name, fn),
    action: (pattern: RegExp, fn: any) => void actions.push({ pattern, fn }),
  };
  return { app, events, actions };
}

describe("buildApp", () => {
  it("wires handlers: mention, thread message, button, webhooks", async () => {
    const { deps, jira, github, store, slack } = makeDeps();
    const { app, events, actions } = fakeBolt();
    buildApp(deps, app, "UBOT");

    await events.get("app_mention")!({ event: { channel: "C1", user: ME, ts: "500.000", text: "<@UBOT> 버그 고쳐줘" } });
    expect(jira.issues.has("DSK-1")).toBe(true);

    store.updateRequest(1, { state: "asking" });
    await events.get("message")!({ event: { channel: "C1", user: ME, ts: "501.000", thread_ts: "500.000", text: "A로 해줘" } });
    expect(github.dispatches.at(-1)!.payload.instruction).toBe("사용자 답변: A로 해줘");

    // a thread reply that mentions the bot arrives as app_mention too — the message handler must not double-handle it
    const before = github.dispatches.length;
    store.updateRequest(1, { state: "asking" });
    await events.get("message")!({ event: { channel: "C1", user: ME, ts: "502.000", thread_ts: "500.000", text: "<@UBOT> B로" } });
    expect(github.dispatches.length).toBe(before);

    let acked = false;
    const action = actions.find((a) => a.pattern.test("merge:abc"))!;
    expect(actions.some((a) => a.pattern.test("deploy:abc"))).toBe(true);
    await action.fn({ ack: async () => { acked = true; }, action: { action_id: "merge:abc" }, body: { user: { id: ME }, channel: { id: "C1" }, message: { ts: "9.9" } } });
    expect(acked).toBe(true);
    expect(slack.ephemerals.at(-1)!.text).toMatch(/이미 처리|쓸 수 없/);

    const hooks = webhookHandlers(deps);
    await hooks.github("pull_request", { action: "opened", pull_request: { number: 6, title: "DSK-1 x", head: { ref: "claude/DSK-1", sha: SHA1 }, user: { login: BOT_LOGIN }, html_url: "u", body: "" } }, PROJECT);
    expect(store.requestByJiraKey("DSK-1")!.prNumber).toBe(6);
    await hooks.jira({ webhookEvent: "jira:issue_updated", user: { accountId: "acc-work" }, issue: { key: "DSK-1", fields: { summary: "s" } }, changelog: { items: [{ field: "assignee", to: "acc-ai" }] } });
  });

  it("bot's own messages and edits are ignored", async () => {
    const { deps, github, store } = makeDeps();
    const { app, events } = fakeBolt();
    buildApp(deps, app, "UBOT");
    await events.get("app_mention")!({ event: { channel: "C1", user: ME, ts: "500.000", text: "<@UBOT> 버그" } });
    store.updateRequest(1, { state: "asking" });
    const before = github.dispatches.length;
    await events.get("message")!({ event: { channel: "C1", bot_id: "B1", ts: "503.000", thread_ts: "500.000", text: "봇 메시지" } });
    await events.get("message")!({ event: { channel: "C1", user: ME, subtype: "message_changed", ts: "504.000", thread_ts: "500.000", text: "수정" } });
    await events.get("message")!({ event: { channel: "C1", user: ME, ts: "505.000", text: "스레드 아닌 일반 메시지" } });
    expect(github.dispatches.length).toBe(before);
  });
});

describe("managerDeps", () => {
  it("builds the MANAGER client and the real runner only with a manager block", async () => {
    const { managerDeps } = await import("../src/main.ts");
    const { realClaudeRunner } = await import("../src/manager/ai.ts");
    const { ManagerClient } = await import("../src/manager/client.ts");
    const { deps } = makeDeps();
    expect(managerDeps(deps.cfg)).toBeUndefined();
    deps.cfg.manager = { channelId: "C0MANAGER", apiUrl: "http://m", allowedUsers: [ME], model: "haiku", timeoutSec: 60 };
    deps.cfg.secrets.managerApiKey = "k";
    const m = managerDeps(deps.cfg)!;
    expect(m.client).toBeInstanceOf(ManagerClient);
    expect(m.run).toBe(realClaudeRunner);
  });
});

describe("before the MANAGER key is in", () => {
  it("#deskora @ai works with today's config and with a manager block whose secret files are not there yet", async () => {
    const { mkdtempSync, writeFileSync, mkdirSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { loadConfig } = await import("../src/config.ts");
    const { managerDeps } = await import("../src/main.ts");
    const base = {
      projects: [{ ...PROJECT }], allowedSlackUsers: [ME], allowedJiraAccounts: ["acc-work"], jiraBaseUrl: "https://jira.example",
      jiraAiAccountId: "acc-ai", githubAppId: 1, httpPort: 0, dbPath: ":memory:", deploySsh: { host: "h", user: "u", keyPath: "k" },
    };
    const manager = { channelId: "C0MANAGER", apiUrl: "http://172.31.250.2:8091", allowedUsers: [ME] };
    for (const raw of [base, { ...base, manager }]) {
      const dir = mkdtempSync(join(tmpdir(), "botcfg-"));
      mkdirSync(join(dir, "s"));
      for (const f of ["slack_bot_token", "slack_app_token", "jira_email", "jira_token", "github_app.pem", "github_webhook_secret", "jira_webhook_secret"]) {
        writeFileSync(join(dir, "s", f), "x");
      }
      writeFileSync(join(dir, "config.json"), JSON.stringify(raw));
      const cfg = loadConfig(join(dir, "config.json"), join(dir, "s"));
      const t = makeDeps();
      t.deps.cfg = cfg;
      t.deps.manager = managerDeps(cfg);
      expect(t.deps.manager).toBeUndefined();
      const { app, events } = fakeBolt();
      buildApp(t.deps, app, "UBOT");
      await events.get("app_mention")!({ event: { channel: PROJECT.slackChannelId, user: ME, ts: "500.000", text: "<@UBOT> 장바구니 버그 고쳐줘" } });
      expect(t.jira.issues.get("DSK-1")?.summary).toBe("장바구니 버그 고쳐줘");
      expect(t.github.dispatches).toHaveLength(1);
      expect(t.slack.texts()).toContain("DSK-1 등록 · AI 작업 시작");
      // a mention in #manager while it is off is ignored, not sent to Jira
      await events.get("app_mention")!({ event: { channel: "C0MANAGER", user: ME, ts: "600.000", text: "<@UBOT> 백업 괜찮아?" } });
      expect(t.jira.issues.size).toBe(1);
    }
  });
});
