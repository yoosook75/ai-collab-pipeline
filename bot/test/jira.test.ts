import { describe, it, expect } from "vitest";
import { Jira } from "../src/jira.ts";

type Call = { method: string; url: string; body?: any; auth?: string };

function fakeFetch(routes: Record<string, (body: any) => { status?: number; json?: unknown }>) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = url.replace("https://jira.example", "");
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: path, body, auth: (init.headers as Record<string, string>)?.Authorization });
    const key = `${method} ${path.split("?")[0]}`;
    const handler = routes[key];
    if (!handler) return new Response("not found", { status: 404 });
    const r = handler(body);
    return new Response(r.json === undefined ? null : JSON.stringify(r.json), { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const jira = (routes: Parameters<typeof fakeFetch>[0]) => {
  const f = fakeFetch(routes);
  return { j: new Jira("https://jira.example", "ai@example.com", "s3cret-token", f.fn), calls: f.calls };
};

const TRANSITIONS = {
  transitions: [
    { id: "11", to: { name: "해야 할 일" } },
    { id: "21", to: { name: "진행 중" } },
    { id: "31", to: { name: "검토 중" } },
    { id: "41", to: { name: "완료" } },
  ],
};

describe("Jira", () => {
  it("createIssue posts to /rest/api/3/issue with basic auth and returns key", async () => {
    const { j, calls } = jira({
      "GET /rest/api/3/issue/createmeta/DSK/issuetypes": () => ({ json: { issueTypes: [{ id: "10", name: "Task", subtask: false }] } }),
      "POST /rest/api/3/issue": () => ({ status: 201, json: { key: "DSK-12" } }),
    });
    expect(await j.createIssue("DSK", "장바구니 버그", "원문")).toBe("DSK-12");
    expect(calls.at(-1)!.auth).toBe("Basic " + Buffer.from("ai@example.com:s3cret-token").toString("base64"));
    expect(calls.at(-1)!.body.fields.project.key).toBe("DSK");
    expect(calls.at(-1)!.body.fields.summary).toBe("장바구니 버그");
  });

  it("createIssue picks the task issue type by id, whatever the locale calls it", async () => {
    const { j, calls } = jira({
      "GET /rest/api/3/issue/createmeta/DSK/issuetypes": () => ({ json: { issueTypes: [
        { id: "1", name: "에픽", subtask: false }, { id: "2", name: "Subtask", subtask: true }, { id: "3", name: "작업", subtask: false } ] } }),
      "POST /rest/api/3/issue": () => ({ status: 201, json: { key: "DSK-3" } }),
    });
    await j.createIssue("DSK", "a", "b");
    await j.createIssue("DSK", "c", "d");
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts[0].body.fields.issuetype).toEqual({ id: "3" });
    expect(calls.filter((c) => c.url.includes("createmeta")).length).toBe(1);
  });

  it("transition only from expected status", async () => {
    const { j, calls } = jira({
      "GET /rest/api/3/issue/DSK-1": () => ({ json: { key: "DSK-1", fields: { summary: "x", status: { name: "완료" }, assignee: null } } }),
      "GET /rest/api/3/issue/DSK-1/transitions": () => ({ json: TRANSITIONS }),
    });
    expect(await j.transitionIfIn("DSK-1", ["해야 할 일"], "진행 중")).toBe(false);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("transition uses the transition whose target status name matches", async () => {
    const { j, calls } = jira({
      "GET /rest/api/3/issue/DSK-1": () => ({ json: { key: "DSK-1", fields: { summary: "x", status: { name: "진행 중" }, assignee: null } } }),
      "GET /rest/api/3/issue/DSK-1/transitions": () => ({ json: TRANSITIONS }),
      "POST /rest/api/3/issue/DSK-1/transitions": () => ({ status: 204 }),
    });
    expect(await j.transitionIfIn("DSK-1", ["진행 중"], "검토 중")).toBe(true);
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ transition: { id: "31" } });
  });

  it("getIssue maps status and assignee", async () => {
    const { j } = jira({
      "GET /rest/api/3/issue/DSK-2": () => ({ json: { key: "DSK-2", fields: { summary: "s", status: { name: "검토 중" }, assignee: { accountId: "acc-ai" } } } }),
    });
    expect(await j.getIssue("DSK-2")).toEqual({ key: "DSK-2", summary: "s", status: "검토 중", assigneeAccountId: "acc-ai" });
  });

  it("never puts token in thrown error message", async () => {
    const { j } = jira({
      "GET /rest/api/3/issue/createmeta/DSK/issuetypes": () => ({ json: { issueTypes: [{ id: "10", name: "Task", subtask: false }] } }),
      "POST /rest/api/3/issue": () => ({ status: 401, json: { errorMessages: ["bad auth"] } }),
    });
    await expect(j.createIssue("DSK", "a", "b")).rejects.toThrow(/401/);
    await j.createIssue("DSK", "a", "b").catch((e) => expect(String(e)).not.toContain("s3cret-token"));
  });
});
