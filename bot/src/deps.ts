import type { Config } from "./config.ts";
import type { Store } from "./store.ts";
import type { Jira } from "./jira.ts";
import type { GitHub } from "./github.ts";
import type { Deployer } from "./deployer.ts";
import type { ManagerClientLike } from "./manager/client.ts";
import type { ClaudeRunner } from "./manager/ai.ts";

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
  /** #manager: present only when config has a manager block */
  manager?: { client: ManagerClientLike; run: ClaudeRunner };
}

export const isAllowedSlackUser = (d: Deps, user: string) => d.cfg.allowedSlackUsers.includes(user);

export const log = (msg: string, e?: unknown) =>
  console.error(`[bot] ${msg}`, e instanceof Error ? e.message : (e ?? ""));

/** Jira statuses that mean "not picked up yet" (DSK's board puts new tickets in 아이디어, others in 해야 할 일). */
export const NOT_STARTED = ["아이디어", "해야 할 일"];
