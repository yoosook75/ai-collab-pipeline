/** Assembly: Slack (Bolt, socket mode) + webhook HTTP server + flows. Run with `tsx src/main.ts`. */
import { pathToFileURL } from "node:url";
import { App } from "@slack/bolt";
import { Octokit } from "@octokit/rest";
import { createAppAuth } from "@octokit/auth-app";
import { loadConfig } from "./config.ts";
import { Store } from "./store.ts";
import { Jira } from "./jira.ts";
import { GitHub } from "./github.ts";
import { Deployer } from "./deployer.ts";
import { createServer, type WebhookHandlers } from "./webhooks.ts";
import { log, type Deps, type SlackLike } from "./deps.ts";
import { onMention, onThreadReply } from "./flows/request.ts";
import { onGithubEvent } from "./flows/github-events.ts";
import { onButton } from "./flows/buttons.ts";
import { onJiraEvent } from "./flows/jira-events.ts";
import type { Config } from "./config.ts";
import { ManagerClient } from "./manager/client.ts";
import { realClaudeRunner } from "./manager/ai.ts";
import { startPoller } from "./manager/poller.ts";

/** #manager pieces, only when the config has a manager block. */
export function managerDeps(cfg: Config): Deps["manager"] {
  if (!cfg.manager || !cfg.secrets.managerApiKey) return undefined;
  return { client: new ManagerClient(cfg.manager.apiUrl, cfg.secrets.managerApiKey), run: realClaudeRunner };
}

/** The slice of a Bolt App we register on (lets tests drive the handlers). */
export interface BoltLike {
  event(name: string, fn: (args: any) => Promise<void>): void;
  action(pattern: RegExp, fn: (args: any) => Promise<void>): void;
}

const guard = (what: string, fn: () => Promise<void>) => fn().catch((e) => log(`${what} 처리 실패`, e));

export function buildApp(d: Deps, app: BoltLike, botUserId: string): void {
  app.event("app_mention", async ({ event }) => {
    if (event.bot_id) return;
    await guard("멘션", () => onMention(d, { channel: event.channel, user: event.user, ts: event.ts, threadTs: event.thread_ts, text: event.text ?? "" }));
  });

  app.event("message", async ({ event }) => {
    // only plain human replies inside a thread; edits, bot posts and mentions (handled by app_mention) are skipped
    if (event.bot_id || event.subtype || !event.user) return;
    if (!event.thread_ts || event.thread_ts === event.ts) return;
    if (String(event.text ?? "").includes(`<@${botUserId}>`)) return;
    await guard("스레드 답글", () => onThreadReply(d, { channel: event.channel, user: event.user, threadTs: event.thread_ts, text: event.text ?? "" }));
  });

  app.action(/^(merge|deploy):/, async ({ ack, action, body }) => {
    await ack();
    await guard("버튼", () => onButton(d, { actionId: action.action_id, user: body.user.id, channel: body.channel?.id, messageTs: body.message?.ts }));
  });
}

export function webhookHandlers(d: Deps): WebhookHandlers {
  return {
    github: (event, payload, project) => onGithubEvent(d, event, payload, project),
    jira: (payload) => onJiraEvent(d, payload),
  };
}

function slackAdapter(client: any): SlackLike {
  return {
    async post(channel, threadTs, text, blocks) {
      const r = await client.chat.postMessage({ channel, text, blocks, thread_ts: threadTs ?? undefined, unfurl_links: false });
      return r.ts as string;
    },
    async update(channel, ts, text, blocks) {
      await client.chat.update({ channel, ts, text, blocks: blocks ?? [] });
    },
    async ephemeral(channel, user, text) {
      await client.chat.postEphemeral({ channel, user, text });
    },
  };
}

async function githubFor(cfg: Deps["cfg"]): Promise<GitHub> {
  const appOctokit = new Octokit({ authStrategy: createAppAuth, auth: { appId: cfg.githubAppId, privateKey: cfg.secrets.githubPrivateKey } });
  const [owner, repo] = cfg.projects[0].repo.split("/");
  const { data } = await appOctokit.rest.apps.getRepoInstallation({ owner, repo });
  const octokit = new Octokit({
    authStrategy: createAppAuth,
    auth: { appId: cfg.githubAppId, privateKey: cfg.secrets.githubPrivateKey, installationId: data.id },
  });
  return new GitHub(octokit as any);
}

export async function start(): Promise<void> {
  const cfg = loadConfig(process.env.BOT_CONFIG ?? "/config/config.json", process.env.BOT_SECRETS ?? "/secrets");
  const store = new Store(cfg.dbPath);
  const bolt = new App({ token: cfg.secrets.slackBotToken, appToken: cfg.secrets.slackAppToken, socketMode: true });
  const auth = await bolt.client.auth.test();
  const deps: Deps = {
    cfg,
    store,
    jira: new Jira(cfg.jiraBaseUrl, cfg.secrets.jiraEmail, cfg.secrets.jiraToken),
    github: await githubFor(cfg),
    deployer: new Deployer(cfg.deploySsh),
    slack: slackAdapter(bolt.client),
    manager: managerDeps(cfg),
  };
  buildApp(deps, bolt as unknown as BoltLike, String(auth.user_id));
  const server = createServer(cfg, webhookHandlers(deps)).listen(cfg.httpPort, "0.0.0.0");
  await bolt.start();
  const stopPoller = deps.manager ? startPoller(deps) : () => {};
  console.log(`[bot] 시작: 슬랙 ${auth.team}/${auth.user}, 웹훅 :${cfg.httpPort}, 프로젝트 ${cfg.projects.map((p) => p.name).join(", ")}${deps.manager ? ", #manager 켜짐" : ""}`);
  if (cfg.managerOff) log(`#manager 꺼짐: ${cfg.managerOff}`);

  const stop = async () => {
    console.log("[bot] 종료 중");
    stopPoller();
    server.close();
    await bolt.stop().catch(() => {});
    store.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start().catch((e) => {
    console.error("[bot] 시작 실패", e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
