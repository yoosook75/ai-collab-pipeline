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
  secrets: {
    slackBotToken: string;
    slackAppToken: string;
    jiraEmail: string;
    jiraToken: string;
    githubPrivateKey: string;
    githubWebhookSecret: string;
    jiraWebhookSecret: string;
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
    secrets,
  };
}

export const projectByChannel = (cfg: Config, channelId: string) =>
  cfg.projects.find((p) => p.slackChannelId === channelId);

export const projectByRepo = (cfg: Config, repo: string) =>
  cfg.projects.find((p) => p.repo.toLowerCase() === repo.toLowerCase());

export const projectByJiraKey = (cfg: Config, key: string) =>
  cfg.projects.find((p) => p.jiraKey === key);
