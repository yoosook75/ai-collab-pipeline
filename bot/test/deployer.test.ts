import { describe, it, expect } from "vitest";
import { Deployer, type ExecFn } from "../src/deployer.ts";

const SHA = "c".repeat(40);
const SSH = { host: "host.docker.internal", user: "acp-appdeploy", keyPath: "/secrets/deploy_key" };

function fakeExec(result: { code: number; stdout: string; stderr?: string }) {
  const calls: { cmd: string; args: string[] }[] = [];
  const exec: ExecFn = async (cmd, args) => {
    calls.push({ cmd, args });
    return { code: result.code, stdout: result.stdout, stderr: result.stderr ?? "" };
  };
  return { exec, calls };
}

describe("Deployer", () => {
  it("parses last JSON line", async () => {
    const out = `Warning: something\n{"result": "deployed", "project": "deskora", "sha": "${SHA}", "previous": "${"d".repeat(40)}", "detail": ""}\n`;
    const { exec } = fakeExec({ code: 0, stdout: out });
    expect(await new Deployer(SSH, exec).deploy("deskora", SHA)).toEqual({ result: "deployed", sha: SHA, previous: "d".repeat(40), detail: "" });
  });

  it("keeps non-zero results that still print JSON", async () => {
    const { exec } = fakeExec({ code: 1, stdout: `{"result": "stale", "project": "deskora", "sha": "${SHA}", "previous": null, "detail": "old"}` });
    expect((await new Deployer(SSH, exec).deploy("deskora", SHA)).result).toBe("stale");
  });

  it("non-JSON or ssh failure → unreachable", async () => {
    expect((await new Deployer(SSH, fakeExec({ code: 255, stdout: "", stderr: "Connection refused" }).exec).deploy("deskora", SHA)).result).toBe("unreachable");
    expect((await new Deployer(SSH, fakeExec({ code: 0, stdout: "hello" }).exec).deploy("deskora", SHA)).result).toBe("unreachable");
  });

  it("rejects sha not 40-hex before running ssh", async () => {
    const { exec, calls } = fakeExec({ code: 0, stdout: "" });
    const r = await new Deployer(SSH, exec).deploy("deskora", "abc; reboot");
    expect(r.result).toBe("rejected");
    expect(calls).toHaveLength(0);
  });

  it("command is exactly deploy <project> <sha>", async () => {
    const { exec, calls } = fakeExec({ code: 0, stdout: `{"result":"deployed","sha":"${SHA}","previous":null,"detail":""}` });
    await new Deployer(SSH, exec).deploy("deskora", SHA);
    expect(calls[0].cmd).toBe("ssh");
    expect(calls[0].args).toEqual([
      "-i", "/secrets/deploy_key", "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
      "-o", "UserKnownHostsFile=/secrets/known_hosts",
      "acp-appdeploy@host.docker.internal", `deploy deskora ${SHA}`,
    ]);
  });
});
