import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, projectByChannel, projectByRepo, projectByJiraKey } from "../src/config.ts";

const SECRET_FILES = {
  slack_bot_token: "xoxb-test",
  slack_app_token: "xapp-test",
  jira_email: "ai@example.com",
  jira_token: "jira-secret-value",
  "github_app.pem": "-----BEGIN KEY-----\nabc\n-----END KEY-----",
  github_webhook_secret: "gh-hook",
  jira_webhook_secret: "jira-hook",
};

const BASE_CONFIG = {
  projects: [{
    name: "deskora", slackChannelId: "C0CMSEJPPEH", repo: "yoosook75/vibe-coding-shopping-mall-api",
    jiraKey: "DSK", deployProject: "deskora", requiredChecks: ["server-tests", "client-checks", "secret-scan"],
    siteUrl: "https://deskora.twstore.kr/",
  }],
  allowedSlackUsers: ["U0CN02FCGQL"],
  allowedJiraAccounts: ["acc-work"],
  jiraBaseUrl: "https://trueway-hq.atlassian.net",
  jiraAiAccountId: "acc-ai",
  githubAppId: 5932449,
  httpPort: 3000,
  dbPath: "/data/bot.sqlite",
  deploySsh: { host: "host.docker.internal", user: "acp-appdeploy", keyPath: "/secrets/deploy_key" },
};

let dir: string;
let secrets: string;
let cfgPath: string;

function setup(config: unknown = BASE_CONFIG, files: Record<string, string> = SECRET_FILES) {
  dir = mkdtempSync(join(tmpdir(), "botcfg-"));
  secrets = join(dir, "secrets");
  mkdirSync(secrets);
  for (const [name, value] of Object.entries(files)) writeFileSync(join(secrets, name), value);
  cfgPath = join(dir, "config.json");
  writeFileSync(cfgPath, JSON.stringify(config));
}

describe("loadConfig", () => {
  beforeEach(() => setup());

  it("loads projects and trims secret files", () => {
    writeFileSync(join(secrets, "slack_bot_token"), "﻿xoxb-test\r\n");
    const cfg = loadConfig(cfgPath, secrets);
    expect(cfg.projects[0].jiraKey).toBe("DSK");
    expect(cfg.secrets.slackBotToken).toBe("xoxb-test");
    expect(cfg.secrets.githubPrivateKey).toContain("BEGIN KEY");
    expect(cfg.githubAppId).toBe(5932449);
  });

  it("throws naming the missing secret file", () => {
    const { jira_token: _, ...rest } = SECRET_FILES;
    setup(BASE_CONFIG, rest);
    expect(() => loadConfig(cfgPath, secrets)).toThrow(/jira_token/);
    try { loadConfig(cfgPath, secrets); } catch (e) { expect(String(e)).not.toContain("jira-secret-value"); }
  });

  it("rejects a project missing requiredChecks", () => {
    const bad = { ...BASE_CONFIG, projects: [{ ...BASE_CONFIG.projects[0], requiredChecks: undefined }] };
    setup(bad);
    expect(() => loadConfig(cfgPath, secrets)).toThrow(/requiredChecks/);
  });

  it("lookup by channel, repo (case-insensitive), jira key", () => {
    const cfg = loadConfig(cfgPath, secrets);
    expect(projectByChannel(cfg, "C0CMSEJPPEH")?.name).toBe("deskora");
    expect(projectByChannel(cfg, "C999")).toBeUndefined();
    expect(projectByRepo(cfg, "Yoosook75/Vibe-Coding-Shopping-Mall-API")?.name).toBe("deskora");
    expect(projectByJiraKey(cfg, "DSK")?.name).toBe("deskora");
    expect(projectByJiraKey(cfg, "XYZ")).toBeUndefined();
  });
});

describe("manager block (#manager → MANAGER)", () => {
  const MANAGER = { channelId: "C0MANAGER", apiUrl: "http://172.31.250.2:8091/", allowedUsers: ["U0CN02FCGQL"] };
  const WITH_SECRETS = { ...SECRET_FILES, manager_api_key: "k".repeat(64) + "\n", claude_oauth_token: "sk-ant-oat-test\n" };

  it("loads the manager block and its two secret files, with defaults", () => {
    setup({ ...BASE_CONFIG, manager: MANAGER }, WITH_SECRETS);
    const cfg = loadConfig(cfgPath, secrets);
    expect(cfg.manager).toEqual({ channelId: "C0MANAGER", apiUrl: "http://172.31.250.2:8091", allowedUsers: ["U0CN02FCGQL"], model: "haiku", timeoutSec: 60 });
    expect(cfg.secrets.managerApiKey).toBe("k".repeat(64));
    expect(cfg.secrets.claudeOauthToken).toBe("sk-ant-oat-test");
  });

  it("keeps a given model and timeout", () => {
    setup({ ...BASE_CONFIG, manager: { ...MANAGER, model: "sonnet", timeoutSec: 30 } }, WITH_SECRETS);
    expect(loadConfig(cfgPath, secrets).manager).toMatchObject({ model: "sonnet", timeoutSec: 30 });
  });

  // #manager problems switch #manager off; they never stop the bot (the #deskora flow keeps working)
  it("switches #manager off, keeping the rest, for a manager block without channelId, apiUrl or allowedUsers", () => {
    for (const k of ["channelId", "apiUrl", "allowedUsers"] as const) {
      const { [k]: _, ...rest } = MANAGER;
      setup({ ...BASE_CONFIG, manager: rest }, WITH_SECRETS);
      const cfg = loadConfig(cfgPath, secrets);
      expect(cfg.manager).toBeUndefined();
      expect(cfg.managerOff).toMatch(new RegExp(k));
      expect(cfg.projects[0].name).toBe("deskora");
    }
    setup({ ...BASE_CONFIG, manager: { ...MANAGER, allowedUsers: [] } }, WITH_SECRETS);
    expect(loadConfig(cfgPath, secrets).managerOff).toMatch(/allowedUsers/);
  });

  it("switches #manager off, keeping the rest, while its secret files are not in yet", () => {
    setup({ ...BASE_CONFIG, manager: MANAGER }, SECRET_FILES);
    const cfg = loadConfig(cfgPath, secrets);
    expect(cfg.manager).toBeUndefined();
    expect(cfg.managerOff).toBe("비밀값 파일이 없음: manager_api_key");
    expect(cfg.secrets.managerApiKey).toBeUndefined();
    expect(cfg.secrets.slackBotToken).toBe("xoxb-test");
    const { claude_oauth_token: _, ...rest } = WITH_SECRETS;
    setup({ ...BASE_CONFIG, manager: MANAGER }, rest);
    expect(loadConfig(cfgPath, secrets).managerOff).toBe("비밀값 파일이 없음: claude_oauth_token");
  });

  it("treats an empty manager secret file as missing", () => {
    setup({ ...BASE_CONFIG, manager: MANAGER }, { ...WITH_SECRETS, manager_api_key: "\n" });
    const cfg = loadConfig(cfgPath, secrets);
    expect(cfg.manager).toBeUndefined();
    expect(cfg.managerOff).toBe("비밀값 파일이 비어 있음: manager_api_key");
  });

  it("still stops on a missing secret of the existing flows", () => {
    const { jira_token: _, ...rest } = SECRET_FILES;
    setup({ ...BASE_CONFIG, manager: MANAGER }, rest);
    expect(() => loadConfig(cfgPath, secrets)).toThrow(/jira_token/);
  });

  it("does not need the manager secrets when there is no manager block", () => {
    setup(BASE_CONFIG, SECRET_FILES);
    const cfg = loadConfig(cfgPath, secrets);
    expect(cfg.manager).toBeUndefined();
    expect(cfg.secrets.managerApiKey).toBeUndefined();
  });
});
