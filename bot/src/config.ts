import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export interface Project {
  name: string;
  slackChannelId: string;
  repo: string;
  jiraKey: string;
  deployProject: string;
  requiredChecks: string[];
  siteUrl: string;
}

/** #manager: MANAGER lookups and approval requests through @ai (spec 2026-12-21-manager-slack-ai). */
export interface ManagerConfig {
  channelId: string;
  /** the bot-only door on the tw-bot network, without a trailing slash */
  apiUrl: string;
  /** who may ask MANAGER for anything; separate from allowedSlackUsers (development requests) */
  allowedUsers: string[];
  /** Claude Code model for the intent step */
  model: string;
  timeoutSec: number;
}

export interface Config {
  projects: Project[];
  allowedSlackUsers: string[];
  allowedJiraAccounts: string[];
  jiraBaseUrl: string;
  jiraAiAccountId: string;
  githubAppId: number;
  /** login of the GitHub App bot that opens PRs and comments ("<slug>[bot]") */
  githubBotLogin: string;
  httpPort: number;
  dbPath: string;
  deploySsh: { host: string; user: string; keyPath: string };
  manager?: ManagerConfig;
  /** why #manager is off although config has a manager block (logged at start; the other flows still run) */
  managerOff?: string;
  secrets: {
    slackBotToken: string;
    slackAppToken: string;
    jiraEmail: string;
    jiraToken: string;
    githubPrivateKey: string;
    githubWebhookSecret: string;
    jiraWebhookSecret: string;
    /** only with a manager block */
    managerApiKey?: string;
    claudeOauthToken?: string;
  };
}

const SECRET_FILES = {
  slackBotToken: "slack_bot_token",
  slackAppToken: "slack_app_token",
  jiraEmail: "jira_email",
  jiraToken: "jira_token",
  githubPrivateKey: "github_app.pem",
  githubWebhookSecret: "github_webhook_secret",
  jiraWebhookSecret: "jira_webhook_secret",
} as const;

const PROJECT_KEYS: (keyof Project)[] = ["name", "slackChannelId", "repo", "jiraKey", "deployProject", "requiredChecks", "siteUrl"];

const MANAGER_SECRET_FILES = { managerApiKey: "manager_api_key", claudeOauthToken: "claude_oauth_token" } as const;

function loadManager(raw: unknown): ManagerConfig | undefined {
  if (raw === undefined || raw === null) return undefined;
  const m = raw as Partial<ManagerConfig>;
  if (typeof m.channelId !== "string" || m.channelId === "") throw new Error("config: manager에 channelId가 없음");
  if (typeof m.apiUrl !== "string" || m.apiUrl === "") throw new Error("config: manager에 apiUrl이 없음");
  if (!Array.isArray(m.allowedUsers) || m.allowedUsers.length === 0) throw new Error("config: manager에 allowedUsers가 없음");
  return {
    channelId: m.channelId,
    apiUrl: m.apiUrl.replace(/\/+$/, ""),
    allowedUsers: m.allowedUsers.map(String),
    model: typeof m.model === "string" && m.model !== "" ? m.model : "haiku",
    timeoutSec: Number(m.timeoutSec ?? 60),
  };
}

function readSecret(dir: string, file: string): string {
  const path = join(dir, file);
  if (!existsSync(path)) throw new Error(`비밀값 파일이 없음: ${file}`);
  return readFileSync(path, "utf8").replace(/^﻿/, "").trim();
}

export function loadConfig(configPath: string, secretsDir: string): Config {
  const raw = JSON.parse(readFileSync(configPath, "utf8"));
  if (!Array.isArray(raw.projects) || raw.projects.length === 0) throw new Error("config: projects가 비어 있음");
  for (const p of raw.projects) {
    for (const k of PROJECT_KEYS) {
      if (p[k] === undefined || p[k] === null || p[k] === "") throw new Error(`config: 프로젝트 ${p.name ?? "?"}에 ${k}가 없음`);
    }
    if (!Array.isArray(p.requiredChecks) || p.requiredChecks.length === 0) throw new Error(`config: ${p.name}의 requiredChecks가 비어 있음`);
  }
  const secrets = Object.fromEntries(
    Object.entries(SECRET_FILES).map(([key, file]) => [key, readSecret(secretsDir, file)]),
  ) as Config["secrets"];
  // a #manager problem (bad block, secret files not in yet) switches #manager off; it never stops the bot
  let manager: ManagerConfig | undefined;
  let managerOff: string | undefined;
  try {
    manager = loadManager(raw.manager);
    if (manager) {
      const found: Partial<Record<keyof typeof MANAGER_SECRET_FILES, string>> = {};
      for (const [key, file] of Object.entries(MANAGER_SECRET_FILES)) {
        const value = readSecret(secretsDir, file);
        if (value === "") throw new Error(`비밀값 파일이 비어 있음: ${file}`);
        found[key as keyof typeof MANAGER_SECRET_FILES] = value;
      }
      Object.assign(secrets, found);
    }
  } catch (e) {
    manager = undefined;
    managerOff = (e as Error).message;
  }
  return {
    projects: raw.projects,
    allowedSlackUsers: raw.allowedSlackUsers ?? [],
    allowedJiraAccounts: raw.allowedJiraAccounts ?? [],
    jiraBaseUrl: String(raw.jiraBaseUrl).replace(/\/$/, ""),
    jiraAiAccountId: raw.jiraAiAccountId,
    githubAppId: Number(raw.githubAppId),
    githubBotLogin: raw.githubBotLogin ?? "acp-ai-bot-yoosook75[bot]",
    httpPort: Number(raw.httpPort ?? 3000),
    dbPath: raw.dbPath ?? "/data/bot.sqlite",
    deploySsh: raw.deploySsh,
    ...(manager ? { manager } : {}),
    ...(managerOff ? { managerOff } : {}),
    secrets,
  };
}

export const projectByChannel = (cfg: Config, channelId: string) =>
  cfg.projects.find((p) => p.slackChannelId === channelId);

export const projectByRepo = (cfg: Config, repo: string) =>
  cfg.projects.find((p) => p.repo.toLowerCase() === repo.toLowerCase());

export const projectByJiraKey = (cfg: Config, key: string) =>
  cfg.projects.find((p) => p.jiraKey === key);
