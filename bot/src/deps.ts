import type { Config } from "./config.ts";
import type { Store } from "./store.ts";
import type { Jira } from "./jira.ts";
import type { GitHub } from "./github.ts";
import type { Deployer } from "./deployer.ts";

export interface SlackLike {
  /** posts a message (in a thread when threadTs is given) and returns its ts */
  post(channel: string, threadTs: string | null, text: string, blocks?: unknown[]): Promise<string>;
  update(channel: string, ts: string, text: string, blocks?: unknown[]): Promise<void>;
  ephemeral(channel: string, user: string, text: string): Promise<void>;
}

type JiraLike = Pick<Jira, "createIssue" | "getIssue" | "transitionIfIn" | "comment" | "assign" | "issueUrl">;
type GitHubLike = Pick<GitHub, "createIssue" | "comment" | "dispatch" | "getPr" | "checks" | "merge" | "isMergedPrCommit" | "prsInRange">;
type DeployerLike = Pick<Deployer, "deploy">;

export interface Deps {
  cfg: Config;
  store: Store;
  jira: JiraLike;
  github: GitHubLike;
  deployer: DeployerLike;
  slack: SlackLike;
}

export const isAllowedSlackUser = (d: Deps, user: string) => d.cfg.allowedSlackUsers.includes(user);

export const log = (msg: string, e?: unknown) =>
  console.error(`[bot] ${msg}`, e instanceof Error ? e.message : (e ?? ""));
