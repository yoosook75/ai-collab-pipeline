/** Webhook intake behind Caddy (acp.trueway.kr/slackbot/*). Verify first, answer 202, then work in the background. */
import { createServer as httpServer, type IncomingMessage, type Server } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { projectByRepo, type Config, type Project } from "./config.ts";

export interface WebhookHandlers {
  github(event: string, payload: any, project: Project): Promise<void>;
  jira(payload: any): Promise<void>;
}

const MAX_BODY = 1024 * 1024;

class TooLarge extends Error {}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new TooLarge());
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const log = (msg: string, e?: unknown) => console.error(`[webhooks] ${msg}`, e instanceof Error ? e.message : (e ?? ""));

export function createServer(cfg: Config, handlers: WebhookHandlers): Server {
  return httpServer(async (req, res) => {
    const reply = (status: number, text = "") => {
      if (!res.headersSent) res.writeHead(status, { "Content-Type": "text/plain" });
      res.end(text);
    };
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://local");
    } catch {
      return reply(400); // a malformed path must not crash the process
    }

    if (req.method === "GET" && url.pathname === "/slackbot/healthz") return reply(200, "ok");

    const isGithub = url.pathname === "/slackbot/hooks/github";
    const isJira = url.pathname === "/slackbot/hooks/jira";
    if (req.method !== "POST" || (!isGithub && !isJira)) return reply(404);

    let body: Buffer;
    try {
      body = await readBody(req);
    } catch (e) {
      return reply(e instanceof TooLarge ? 413 : 400);
    }

    if (isGithub) {
      const sig = String(req.headers["x-hub-signature-256"] ?? "");
      const expected = "sha256=" + createHmac("sha256", cfg.secrets.githubWebhookSecret).update(body).digest("hex");
      if (!safeEqual(sig, expected)) return reply(401);
      let payload: any;
      try {
        payload = JSON.parse(body.toString("utf8"));
      } catch {
        return reply(400);
      }
      const event = String(req.headers["x-github-event"] ?? "");
      const project = payload?.repository?.full_name ? projectByRepo(cfg, payload.repository.full_name) : undefined;
      reply(202);
      if (project) handlers.github(event, payload, project).catch((e) => log(`github ${event} 처리 실패`, e));
      return;
    }

    if (!safeEqual(url.searchParams.get("secret") ?? "", cfg.secrets.jiraWebhookSecret)) return reply(401);
    let payload: any;
    try {
      payload = JSON.parse(body.toString("utf8"));
    } catch {
      return reply(400);
    }
    reply(202);
    handlers.jira(payload).catch((e) => log("jira 처리 실패", e));
  });
}
