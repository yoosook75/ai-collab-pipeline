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
