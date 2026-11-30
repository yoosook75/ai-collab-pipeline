#!/usr/bin/env python3
"""App deploy for projects on the shared VPS (first: deskora). Stdlib only.

Does exactly one thing: deploy <project> at <commit on origin/main>, verify, roll back on failure.

  app_deploy.py deploy <project> <40-hex sha>
  app_deploy.py --ssh            forced-command mode: reads SSH_ORIGINAL_COMMAND ("deploy <project> <sha>")

Prints one JSON line {"result", "project", "sha", "previous", "detail"}.
result: deployed | already_deployed | rolled_back | rollback_failed | build_failed | busy | stale | rejected
"""
import json
import os
import re
import subprocess

CONFIG = os.environ.get("APP_DEPLOY_CONFIG", "/etc/acp-deploy/projects.json")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
REQUIRED_KEYS = ("dir", "git_user", "compose_files", "services", "containers", "health", "resolve", "deploy_key")


def run_cmd(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True)
    return p.returncode, (p.stdout or p.stderr).strip()


def load_projects(path=CONFIG):
    with open(path, encoding="utf-8") as f:
        projects = json.load(f)
    for name, p in projects.items():
        missing = [k for k in REQUIRED_KEYS if k not in p]
        if missing:
            raise ValueError(f"{name}: missing {', '.join(missing)}")
    return projects


def parse_command(text, projects):
    """'deploy <project> <sha>' -> (project, sha). Anything else raises ValueError."""
    parts = (text or "").split(" ")
    if len(parts) != 3 or parts[0] != "deploy":
        raise ValueError("expected: deploy <project> <40-hex sha>")
    _, project, sha = parts
    if project not in projects:
        raise ValueError(f"unknown project: {project}")
    if not SHA_RE.match(sha):
        raise ValueError("sha must be 40 lowercase hex characters")
    return project, sha


def git(project, *args):
    return ["sudo", "-u", project["git_user"], "git", "-C", project["dir"], *args]


def is_ancestor(run, project, a, b):
    rc, _ = run(git(project, "merge-base", "--is-ancestor", a, b))
    return rc == 0


def classify_target(run, project, sha, deployed):
    """ok | rejected (not on origin/<branch>) | stale (older than deployed) | already_deployed."""
    branch = project.get("branch", "main")
    if not is_ancestor(run, project, sha, f"origin/{branch}"):
        return "rejected"
    if deployed == sha:
        return "already_deployed"
    if deployed and is_ancestor(run, project, sha, deployed):
        return "stale"
    return "ok"
