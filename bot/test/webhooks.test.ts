import { describe, it, expect, afterEach } from "vitest";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createServer } from "../src/webhooks.ts";
import type { Config } from "../src/config.ts";

const cfg = {
  projects: [{ name: "deskora", slackChannelId: "C1", repo: "yoosook75/deskora", jiraKey: "DSK", deployProject: "deskora", requiredChecks: ["a"], siteUrl: "x" }],
  secrets: { githubWebhookSecret: "gh-secret", jiraWebhookSecret: "jira-secret" },
} as unknown as Config;

let server: Server | undefined;
const seen: { kind: string; event?: string; project?: string }[] = [];
const handlers = {
  github: async (event: string, _p: any, project: { name: string }) => { seen.push({ kind: "github", event, project: project.name }); },
  jira: async () => { seen.push({ kind: "jira" }); },
};

async function start() {
  seen.length = 0;
  server = createServer(cfg, handlers);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}
afterEach(() => server?.close());

const sign = (body: string, secret = "gh-secret") => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
const settle = () => new Promise((r) => setTimeout(r, 20));

describe("webhooks", () => {
  it("rejects bad signature", async () => {
    const base = await start();
    const body = JSON.stringify({ repository: { full_name: "yoosook75/deskora" } });
    const res = await fetch(base + "/slackbot/hooks/github", { method: "POST", body, headers: { "X-GitHub-Event": "push", "X-Hub-Signature-256": sign(body, "wrong") } });
    expect(res.status).toBe(401);
    await settle();
    expect(seen).toEqual([]);
  });

  it("accepts good signature and calls github handler with project", async () => {
    const base = await start();
    const body = JSON.stringify({ repository: { full_name: "yoosook75/deskora" } });
    const res = await fetch(base + "/slackbot/hooks/github", { method: "POST", body, headers: { "X-GitHub-Event": "pull_request", "X-Hub-Signature-256": sign(body) } });
    expect(res.status).toBe(202);
    await settle();
    expect(seen).toEqual([{ kind: "github", event: "pull_request", project: "deskora" }]);
  });

  it("ignores unknown repo", async () => {
    const base = await start();
    const body = JSON.stringify({ repository: { full_name: "someone/else" } });
    const res = await fetch(base + "/slackbot/hooks/github", { method: "POST", body, headers: { "X-GitHub-Event": "push", "X-Hub-Signature-256": sign(body) } });
    expect(res.status).toBe(202);
    await settle();
    expect(seen).toEqual([]);
  });

  it("jira wrong secret → 401, right secret → handler", async () => {
    const base = await start();
    const body = JSON.stringify({ webhookEvent: "jira:issue_updated" });
    expect((await fetch(base + "/slackbot/hooks/jira?secret=nope", { method: "POST", body })).status).toBe(401);
    expect((await fetch(base + "/slackbot/hooks/jira", { method: "POST", body })).status).toBe(401);
    expect((await fetch(base + "/slackbot/hooks/jira?secret=jira-secret", { method: "POST", body })).status).toBe(202);
    await settle();
    expect(seen).toEqual([{ kind: "jira" }]);
  });

  it("healthz 200", async () => {
    const base = await start();
    const res = await fetch(base + "/slackbot/healthz");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  it("oversized body 413", async () => {
    const base = await start();
    const body = "x".repeat(1024 * 1024 + 10);
    const res = await fetch(base + "/slackbot/hooks/github", { method: "POST", body, headers: { "X-GitHub-Event": "push", "X-Hub-Signature-256": sign(body) } });
    expect(res.status).toBe(413);
  });

  it("unknown path 404, handler errors do not crash the server", async () => {
    const base = await start();
    expect((await fetch(base + "/other")).status).toBe(404);
    const boom = createServer(cfg, { github: async () => { throw new Error("x"); }, jira: async () => {} });
    await new Promise<void>((r) => boom.listen(0, "127.0.0.1", r));
    const b2 = `http://127.0.0.1:${(boom.address() as AddressInfo).port}`;
    const body = JSON.stringify({ repository: { full_name: "yoosook75/deskora" } });
    expect((await fetch(b2 + "/slackbot/hooks/github", { method: "POST", body, headers: { "X-GitHub-Event": "push", "X-Hub-Signature-256": sign(body) } })).status).toBe(202);
    await settle();
    expect((await fetch(b2 + "/slackbot/healthz")).status).toBe(200);
    boom.close();
  });
});
