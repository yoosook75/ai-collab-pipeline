/** Calls /opt/acp/bin/app_deploy.py through the SSH forced command; the only thing the bot can ask the host. */
import { execFile } from "node:child_process";
import { posix } from "node:path";

export type DeployResult =
  | "deployed" | "already_deployed" | "rolled_back" | "rollback_failed" | "build_failed"
  | "preflight_failed" | "interrupted" | "busy" | "stale" | "rejected" | "unreachable";

export interface DeployOutcome {
  result: DeployResult;
  sha: string;
  previous: string | null;
  detail: string;
}

export type ExecFn = (cmd: string, args: string[], timeoutMs: number) => Promise<{ code: number; stdout: string; stderr: string }>;

const KNOWN = new Set<DeployResult>([
  "deployed", "already_deployed", "rolled_back", "rollback_failed", "build_failed",
  "preflight_failed", "interrupted", "busy", "stale", "rejected",
]);
const SHA_RE = /^[0-9a-f]{40}$/;
const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

export const defaultExec: ExecFn = (cmd, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

export class Deployer {
  constructor(
    private ssh: { host: string; user: string; keyPath: string },
    private exec: ExecFn = defaultExec,
    private timeoutMs = 15 * 60 * 1000,
  ) {}

  async deploy(project: string, sha: string): Promise<DeployOutcome> {
    if (!SHA_RE.test(sha) || !NAME_RE.test(project)) {
      return { result: "rejected", sha, previous: null, detail: "잘못된 배포 대상" };
    }
    const { code, stdout, stderr } = await this.exec("ssh", [
      "-i", this.ssh.keyPath, "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
      // host key pinned next to the deploy key (the container user has no ~/.ssh)
      "-o", `UserKnownHostsFile=${posix.join(posix.dirname(this.ssh.keyPath), "known_hosts")}`,
      `${this.ssh.user}@${this.ssh.host}`, `deploy ${project} ${sha}`,
    ], this.timeoutMs);
    const line = stdout.trim().split("\n").reverse().find((l) => l.trim().startsWith("{"));
    if (line) {
      try {
        const j = JSON.parse(line);
        if (KNOWN.has(j.result)) return { result: j.result, sha: j.sha ?? sha, previous: j.previous ?? null, detail: j.detail ?? "" };
      } catch {
        /* fall through */
      }
    }
    return { result: "unreachable", sha, previous: null, detail: `배포 서버 응답 없음(코드 ${code}) ${stderr.slice(-200)}`.trim() };
  }
}
