import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const noComments = (s: string) => s.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");

describe("bot image and compose for #manager", () => {
  it("installs one pinned Claude Code version", () => {
    const df = noComments(read("../Dockerfile"));
    expect(df).toMatch(/npm install -g @anthropic-ai\/claude-code@\d+\.\d+\.\d+(\s|$)/);
    expect(df).not.toMatch(/claude-code@(latest|\^|~)/);
  });

  it("joins the internal tw-bot network next to acp-edge and opens no port", () => {
    const c = noComments(read("../../deploy/slackbot/compose.yaml"));
    expect(c).toMatch(/networks: \[acp-edge, tw-bot\]/);
    expect(c).toMatch(/\n  tw-bot:\n    external: true/);
    expect(c).not.toMatch(/^\s*ports:/m);
    expect(c).toMatch(/HOME: \/tmp\/home/);
    expect(c).toMatch(/read_only: true/);
  });

  it("documents the two secret files and the way back", () => {
    const doc = read("../../deploy/server-setup.md");
    for (const s of ["manager_api_key", "claude_oauth_token", "tw-bot", "1500", "manager"]) expect(doc).toContain(s);
    const secrets = read("../../docs/operations/secrets.md");
    expect(secrets).toContain("manager_api_key");
    expect(secrets).toContain("claude_oauth_token");
  });
});
