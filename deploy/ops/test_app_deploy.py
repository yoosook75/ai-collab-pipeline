"""Tests for app_deploy.py — run: python -m unittest deploy/ops/test_app_deploy.py"""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import app_deploy as ad  # noqa: E402

EXAMPLE = os.path.join(os.path.dirname(__file__), "app-deploy-projects.example.json")
PROJECTS = json.load(open(EXAMPLE, encoding="utf-8"))
PROJ = PROJECTS["deskora"]
OLD = "1" * 40
NEW = "2" * 40


class FakeGit:
    """Answers `git merge-base --is-ancestor A B` from a set of (A, B) pairs; records git commands."""

    def __init__(self, ancestors):
        self.ancestors = set(ancestors)
        self.git_cmds = []

    def __call__(self, cmd):
        joined = " ".join(cmd)
        if " git " in f" {joined} ":
            self.git_cmds.append(joined)
        if "merge-base" in cmd and "--is-ancestor" in cmd:
            a, b = cmd[-2], cmd[-1]
            return (0, "") if (a, b) in self.ancestors or a == b else (1, "")
        return 0, ""


class ParseCommand(unittest.TestCase):
    def test_accepts_known_project_and_full_sha(self):
        self.assertEqual(ad.parse_command("deploy deskora " + "a" * 40, PROJECTS), ("deskora", "a" * 40))

    def test_rejects_unknown_project(self):
        with self.assertRaises(ValueError):
            ad.parse_command("deploy g7 " + "a" * 40, PROJECTS)

    def test_rejects_short_sha_and_extra_words(self):
        for bad in ["deploy deskora abc123", "deploy deskora " + "a" * 40 + " ; rm -rf /",
                    "rollback deskora " + "a" * 40, "", "deploy deskora " + "A" * 40, None]:
            with self.assertRaises(ValueError, msg=repr(bad)):
                ad.parse_command(bad, PROJECTS)


class LoadProjects(unittest.TestCase):
    def test_example_has_required_keys(self):
        p = ad.load_projects(EXAMPLE)
        for k in ["dir", "git_user", "compose_files", "services", "containers", "health", "resolve", "deploy_key"]:
            self.assertIn(k, p["deskora"])


class ClassifyTarget(unittest.TestCase):
    def test_rejects_commit_not_on_main(self):
        self.assertEqual(ad.classify_target(FakeGit(ancestors=set()), PROJ, NEW, OLD), "rejected")

    def test_stale_when_target_is_ancestor_of_deployed(self):
        run = FakeGit(ancestors={(OLD, "origin/main"), (OLD, NEW)})
        self.assertEqual(ad.classify_target(run, PROJ, OLD, NEW), "stale")

    def test_already_deployed(self):
        self.assertEqual(ad.classify_target(FakeGit(ancestors={(NEW, "origin/main")}), PROJ, NEW, NEW), "already_deployed")

    def test_ok_for_newer_main_commit(self):
        run = FakeGit(ancestors={(NEW, "origin/main"), (OLD, NEW)})
        self.assertEqual(ad.classify_target(run, PROJ, NEW, OLD), "ok")

    def test_ok_when_nothing_recorded_yet(self):
        self.assertEqual(ad.classify_target(FakeGit(ancestors={(NEW, "origin/main")}), PROJ, NEW, None), "ok")

    def test_git_runs_as_project_user_in_project_dir(self):
        run = FakeGit(ancestors={(NEW, "origin/main")})
        ad.classify_target(run, PROJ, NEW, None)
        self.assertTrue(run.git_cmds)
        self.assertTrue(all(c.startswith("sudo -u deskora git -C /opt/apps/deskora-shopping-mall/api") for c in run.git_cmds),
                        run.git_cmds)


class FakeRunner(FakeGit):
    """Whole-host fake: git, docker, docker compose, curl."""

    def __init__(self, ancestors=None, head=OLD, build_ok=True, health_ok=True, health_ok_after_rollback=True):
        super().__init__(ancestors if ancestors is not None else {(NEW, "origin/main"), (OLD, NEW), (OLD, "origin/main")})
        self.head, self.build_ok = head, build_ok
        self.health_ok, self.health_ok_after_rollback = health_ok, health_ok_after_rollback
        self.rolled_back = False
        self.cmds = []

    def __call__(self, cmd):
        j = " ".join(cmd)
        self.cmds.append(j)
        if "merge-base" in cmd:
            return super().__call__(cmd)
        if " git " in f" {j} ":
            self.git_cmds.append(j)
            if "rev-parse" in cmd:
                return 0, self.head
            if "reset" in cmd and "--hard" in cmd:
                self.head = cmd[-1]  # like real git: HEAD follows the reset
            return 0, ""
        if cmd[:2] == ["docker", "inspect"]:
            fmt = cmd[cmd.index("-f") + 1]
            name = cmd[-1]
            if fmt == "{{.Image}}":
                return 0, f"sha256:{name}-current"
            if fmt == "{{.Config.Image}}":
                return 0, {"deskora-api": "api-api", "deskora-web": "api-web"}[name]
            if "com.docker.compose.project" in fmt:
                return 0, "api"
        if cmd[:2] == ["docker", "tag"] and cmd[2].endswith(":deploy-backup"):
            self.rolled_back = True
        if cmd[:2] == ["docker", "compose"] and "build" in cmd:
            return (0, "built") if self.build_ok else (1, "npm ERR! build failed")
        if cmd[0] == "curl":
            ok = self.health_ok_after_rollback if self.rolled_back else self.health_ok
            return 0, "200" if ok else "502"
        return 0, ""


class DeployBase(unittest.TestCase):
    def setUp(self):
        import tempfile
        self.tmp = tempfile.TemporaryDirectory()
        self.lock_dir = os.path.join(self.tmp.name, "lock")
        self.state_dir = os.path.join(self.tmp.name, "state")
        self.sent = []
        self.run = None

    def tearDown(self):
        self.tmp.cleanup()

    def deploy_with(self, run, target=NEW, deployed=None, send=None):
        self.run = run
        if deployed:
            os.makedirs(self.state_dir, exist_ok=True)
            with open(os.path.join(self.state_dir, "deskora.json"), "w") as f:
                json.dump({"sha": deployed, "at": "2026-11-30T00:00:00Z"}, f)
        return ad.deploy("deskora", target, PROJECTS, run=run, settle=0, retry_wait=0,
                         lock_dir=self.lock_dir, state_dir=self.state_dir,
                         send=send or (lambda t, d, level, **k: self.sent.append((level, t))))

    def log(self):
        return "\n".join(self.run.cmds) if self.run else ""

    def state(self):
        with open(os.path.join(self.state_dir, "deskora.json")) as f:
            return json.load(f)

class Deploy(DeployBase):
    def test_success_backs_up_builds_and_records(self):
        r = self.deploy_with(FakeRunner())
        self.assertEqual(r["result"], "deployed", r)
        self.assertEqual((r["sha"], r["previous"]), (NEW, OLD))
        log = self.log()
        self.assertIn("docker tag sha256:deskora-api-current deskora-api:deploy-backup", log)
        self.assertIn("docker tag sha256:deskora-web-current deskora-web:deploy-backup", log)
        self.assertIn("fetch origin main", log)
        self.assertIn(f"reset --hard {NEW}", log)
        self.assertIn("-f /opt/apps/deskora-shopping-mall/api/compose.yaml -f /opt/apps/deskora-shopping-mall/api/compose.override.yaml", log)
        self.assertIn("build api web", log)
        self.assertIn("up -d --no-deps api web", log)
        self.assertEqual(self.state()["sha"], NEW)
        self.assertEqual(self.sent[0][0], "info")

    def test_fetch_uses_read_only_deploy_key(self):
        self.deploy_with(FakeRunner())
        fetch = [c for c in self.run.cmds if "fetch origin main" in c][0]
        self.assertIn("GIT_SSH_COMMAND=ssh -i /etc/acp-deploy/keys/deskora -o IdentitiesOnly=yes", fetch)

    def test_never_cleans_untracked_files(self):
        self.deploy_with(FakeRunner(health_ok=False))
        self.assertNotIn("git clean", self.log())
        self.assertNotIn("checkout -- .", self.log())
        self.assertNotIn("stash", self.log())

    def test_failed_health_rolls_back_images_and_git(self):
        r = self.deploy_with(FakeRunner(health_ok=False, health_ok_after_rollback=True))
        self.assertEqual(r["result"], "rolled_back", r)
        log = self.log()
        self.assertIn("docker tag deskora-api:deploy-backup api-api", log)
        self.assertIn("docker tag deskora-web:deploy-backup api-web", log)
        self.assertIn(f"reset --hard {OLD}", log)
        self.assertIn("up -d --no-deps --no-build api web", log)
        self.assertEqual(self.state()["sha"], OLD)
        self.assertEqual(self.sent[0][0], "warn")

    def test_build_failure_leaves_running_site(self):
        r = self.deploy_with(FakeRunner(build_ok=False))
        self.assertEqual(r["result"], "build_failed", r)
        self.assertNotIn("up -d", self.log())
        self.assertIn(f"reset --hard {OLD}", self.log())
        self.assertEqual(self.sent[0][0], "warn")

    def test_rollback_failure_is_critical(self):
        r = self.deploy_with(FakeRunner(health_ok=False, health_ok_after_rollback=False))
        self.assertEqual(r["result"], "rollback_failed", r)
        self.assertEqual(self.sent[0][0], "critical")

    def test_second_run_is_busy(self):
        held = ad.acquire_lock(self.lock_dir, "deskora")
        try:
            r = self.deploy_with(FakeRunner())
        finally:
            ad.release_lock(held)
        self.assertEqual(r["result"], "busy")
        self.assertEqual(self.log(), "")
        self.assertEqual(self.sent, [])

    def test_lock_is_released_after_run(self):
        self.deploy_with(FakeRunner())
        held = ad.acquire_lock(self.lock_dir, "deskora")
        self.assertIsNotNone(held)
        ad.release_lock(held)

    def test_rejected_and_stale_touch_nothing(self):
        r = self.deploy_with(FakeRunner(ancestors=set()), target=NEW, deployed=OLD)
        self.assertEqual(r["result"], "rejected")
        self.assertNotIn("docker", self.log())
        r = self.deploy_with(FakeRunner(), target=OLD, deployed=NEW)
        self.assertEqual(r["result"], "stale")
        self.assertNotIn("docker", self.log())
        self.assertEqual(self.sent, [])

    def test_already_deployed_records_state_without_restarting(self):
        r = self.deploy_with(FakeRunner(head=NEW), target=NEW)
        self.assertEqual(r["result"], "already_deployed")
        self.assertNotIn("docker", self.log())
        self.assertEqual(self.state()["sha"], NEW)

    def test_previous_comes_from_git_head_when_no_state(self):
        r = self.deploy_with(FakeRunner(head=OLD))
        self.assertEqual(r["previous"], OLD)


class FailingRunner(FakeRunner):
    """FakeRunner that fails (or raises) on the first command containing `needle`."""

    def __init__(self, needle, raise_exc=False, **kw):
        super().__init__(**kw)
        self.needle, self.raise_exc, self.hit = needle, raise_exc, False

    def __call__(self, cmd):
        j = " ".join(cmd)
        if not self.hit and self.needle in j:
            self.hit = True
            self.cmds.append(j)
            if self.raise_exc:
                raise OSError("boom")
            return 1, "error: simulated failure"
        return super().__call__(cmd)


class HeadMismatchRunner(FakeRunner):
    def __call__(self, cmd):
        if "rev-parse" in cmd and self.cmds and any("reset --hard" in c for c in self.cmds):
            self.cmds.append(" ".join(cmd))
            return 0, OLD  # reset "succeeded" but HEAD did not move
        return super().__call__(cmd)


class DeployFailurePaths(DeployBase):
    def test_reset_failure_touches_no_containers(self):
        r = self.deploy_with(FailingRunner(f"reset --hard {NEW}"))
        self.assertEqual(r["result"], "preflight_failed", r)
        self.assertNotIn(" build ", self.log())
        self.assertNotIn(" up ", self.log())
        self.assertNotIn("in_progress", self.state() if os.path.exists(os.path.join(self.state_dir, "deskora.json")) else {})

    def test_head_must_match_target_after_reset(self):
        r = self.deploy_with(HeadMismatchRunner())
        self.assertEqual(r["result"], "preflight_failed", r)
        self.assertNotIn(" build ", self.log())

    def test_inspect_failure_aborts_before_any_change(self):
        r = self.deploy_with(FailingRunner("{{.Image}}"))
        self.assertEqual(r["result"], "preflight_failed", r)
        self.assertNotIn("reset --hard", self.log())

    def test_backup_tag_failure_aborts_before_any_change(self):
        r = self.deploy_with(FailingRunner(":deploy-backup"))
        self.assertEqual(r["result"], "preflight_failed", r)
        self.assertNotIn("reset --hard", self.log())

    def test_up_failure_rolls_back(self):
        r = self.deploy_with(FailingRunner("up -d --no-deps api web"))
        self.assertEqual(r["result"], "rolled_back", r)
        self.assertIn(f"reset --hard {OLD}", self.log())

    def test_up_never_touches_dependencies(self):
        self.deploy_with(FakeRunner(health_ok=False))
        ups = [c for c in self.run.cmds if " up " in f" {c} "]
        self.assertTrue(ups)
        self.assertTrue(all("--no-deps" in c for c in ups), ups)

    def test_unexpected_exception_mid_run_rolls_back_and_alerts(self):
        r = self.deploy_with(FailingRunner("build api web", raise_exc=True))
        self.assertEqual(r["result"], "rolled_back", r)
        self.assertIn(f"reset --hard {OLD}", self.log())
        self.assertIn("critical", [lvl for lvl, _ in self.sent])

    def test_in_progress_marker_is_written_before_reset_and_cleared_after(self):
        seen = {}
        test = self

        class Peek(FakeRunner):
            def __call__(self, cmd):
                if "build" in cmd:
                    with open(os.path.join(test.state_dir, "deskora.json")) as f:
                        seen.update(json.load(f))
                return super().__call__(cmd)

        r = self.deploy_with(Peek())
        self.assertEqual(r["result"], "deployed")
        self.assertEqual(seen.get("in_progress", {}).get("sha"), NEW)
        self.assertNotIn("in_progress", self.state())

    def test_interrupted_previous_run_blocks_next_deploy(self):
        os.makedirs(self.state_dir, exist_ok=True)
        with open(os.path.join(self.state_dir, "deskora.json"), "w") as f:
            json.dump({"sha": OLD, "in_progress": {"sha": NEW, "previous": OLD, "at": "x"}}, f)
        r = self.deploy_with(FakeRunner())
        self.assertEqual(r["result"], "interrupted", r)
        self.assertNotIn("docker", self.log())
        self.assertNotIn("reset --hard", self.log())
        self.assertIn("critical", [lvl for lvl, _ in self.sent])


class Cli(unittest.TestCase):
    def test_ssh_mode_ignores_hangup(self):
        called = []
        orig = ad._ignore_hangup
        ad._ignore_hangup = lambda: called.append(True)
        try:
            Cli.run_main(self, ["--ssh"], {"SSH_ORIGINAL_COMMAND": f"deploy deskora {NEW}"}, FakeRunner())
        finally:
            ad._ignore_hangup = orig
        self.assertEqual(called, [True])

    def run_main(self, argv, environ, run):
        import contextlib
        import io
        import tempfile
        buf = io.StringIO()
        with tempfile.TemporaryDirectory() as d, contextlib.redirect_stdout(buf):
            code = ad.main(argv, environ=environ, run=run, projects=PROJECTS,
                           lock_dir=os.path.join(d, "l"), state_dir=os.path.join(d, "s"),
                           settle=0, retry_wait=0, send=lambda *a, **k: None)
        return code, json.loads(buf.getvalue().strip().splitlines()[-1])

    def test_ssh_mode_reads_original_command_only(self):
        run = FakeRunner()
        code, out = self.run_main(["--ssh"], {"SSH_ORIGINAL_COMMAND": f"deploy deskora {NEW}; reboot"}, run)
        self.assertEqual((code, out["result"]), (1, "rejected"))
        self.assertEqual(run.cmds, [])

    def test_ssh_mode_deploys(self):
        code, out = self.run_main(["--ssh"], {"SSH_ORIGINAL_COMMAND": f"deploy deskora {NEW}"}, FakeRunner())
        self.assertEqual((code, out["result"]), (0, "deployed"))

    def test_direct_mode_and_exit_codes(self):
        code, out = self.run_main(["deploy", "deskora", NEW], {}, FakeRunner(health_ok=False))
        self.assertEqual((code, out["result"]), (1, "rolled_back"))
        code, out = self.run_main(["deploy", "deskora", "abc"], {}, FakeRunner())
        self.assertEqual((code, out["result"]), (1, "rejected"))


if __name__ == "__main__":
    unittest.main()
