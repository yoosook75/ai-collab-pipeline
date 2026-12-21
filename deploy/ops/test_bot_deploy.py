"""Tests for bot_deploy.py — run (Linux): python -m unittest deploy/ops/test_bot_deploy.py"""
import fcntl
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

sys.path.insert(0, os.path.dirname(__file__))
import bot_deploy as bd  # noqa: E402

OLD = "1" * 40
NEW = "2" * 40
IMG = lambda sha: f"ghcr.io/yoosook75/acp-slackbot:{sha}"  # noqa: E731
START_ON = "[bot] 시작: 슬랙 trueway/ai, 웹훅 :3000, 프로젝트 deskora, #manager 켜짐\n"
START_OFF = "[bot] 시작: 슬랙 trueway/ai, 웹훅 :3000, 프로젝트 deskora\n[bot] #manager 꺼짐: 비밀값 파일이 없음: manager_api_key\n"


class FakeDocker:
    """Scripted docker: one running container whose image changes on `compose up`."""

    def __init__(self, current=IMG(OLD), images=None, unpullable=()):
        self.current = current
        # image -> how the container behaves when started from it
        self.images = {IMG(OLD): {"log": START_ON, "health": True, "restarts": 0}}
        self.images.update(images or {})
        self.unpullable = set(unpullable)
        self.old_log = self.images.get(current, {}).get("log", "") if current else ""
        self.cmds = []

    def __call__(self, cmd):
        self.cmds.append(cmd)
        b = self.images.get(self.current, {})
        if cmd[:4] == ["docker", "inspect", "-f", "{{.Config.Image}}"]:
            return (0, self.current) if self.current else (1, "Error: No such object: acp-slackbot")
        if cmd[:4] == ["docker", "inspect", "-f", "{{.State.Status}} {{.RestartCount}}"]:
            seq = b.get("restarts_seq")
            n = seq.pop(0) if seq and len(seq) > 1 else (seq[0] if seq else b.get("restarts", 0))
            return 0, f"running {n}"
        if cmd[:2] == ["docker", "logs"]:
            return (0, b.get("log", "")) if "--since" in cmd else (0, self.old_log)
        if cmd[:2] == ["docker", "pull"]:
            return (1, "manifest unknown") if cmd[2] in self.unpullable else (0, "ok")
        if cmd[:1] == ["env"] and "up" in cmd:
            image = cmd[1].split("=", 1)[1]
            if image not in self.images:
                self.images[image] = {"log": START_ON, "health": True, "restarts": 0}
            self.current = image
            return 0, ""
        if cmd[:3] == ["docker", "exec", "acp-slackbot"]:
            return (0, "") if b.get("health") else (1, "fetch failed")
        raise AssertionError(f"unexpected command {cmd}")

    def ups(self):
        return [c[1].split("=", 1)[1] for c in self.cmds if c[:1] == ["env"]]


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.lock_dir = os.path.join(self.tmp, "botdeploy")
        self.deskora_lock = os.path.join(self.tmp, "deskora.lock")
        open(self.deskora_lock, "w").close()

    def deploy(self, docker, sha=NEW):
        return bd.deploy(sha, run=docker, sleep=lambda s: None, lock_dir=self.lock_dir,
                         deskora_lock=self.deskora_lock, tries=3, wait=0, stable=0, now=lambda: "2026-12-21T12:00:00Z")

    def state(self):
        with open(os.path.join(self.lock_dir, "state.json"), encoding="utf-8") as f:
            return json.load(f)


class ParseCommand(unittest.TestCase):
    def test_parse_accepts_only_deploy_bot_and_full_sha(self):
        self.assertEqual(bd.parse_command("deploy-bot " + NEW), NEW)
        for bad in ["deploy-bot abc123", "deploy-bot " + "A" * 40, "deploy-bot " + NEW + " ; rm -rf /",
                    "deploy deskora " + NEW, "", None, "deploy-bot  " + NEW]:
            with self.assertRaises(ValueError, msg=repr(bad)):
                bd.parse_command(bad)


class Deploy(Base):
    def test_deploys_and_records_state(self):
        d = FakeDocker()
        r = self.deploy(d)
        self.assertEqual(r, {"result": "deployed", "sha": NEW, "previous": OLD, "detail": r["detail"]})
        self.assertEqual(d.ups(), [IMG(NEW)])
        up = next(c for c in d.cmds if c[:1] == ["env"])
        self.assertEqual(up, ["env", "BOT_IMAGE=" + IMG(NEW), "docker", "compose", "-f", "/opt/acp/slackbot/compose.yaml", "up", "-d"])
        self.assertEqual(self.state(), {"sha": NEW, "previous": OLD, "manager": True})

    def test_same_image_is_already_deployed(self):
        d = FakeDocker(current=IMG(NEW), images={IMG(NEW): {"log": START_ON, "health": True, "restarts": 0}})
        self.assertEqual(self.deploy(d)["result"], "already_deployed")
        self.assertFalse([c for c in d.cmds if c[:2] == ["docker", "pull"] or c[:1] == ["env"]])

    def test_pull_failure_rejects_without_restart(self):
        d = FakeDocker(unpullable={IMG(NEW)})
        r = self.deploy(d)
        self.assertEqual(r["result"], "rejected")
        self.assertEqual(d.ups(), [])

    def test_busy_when_deskora_deploys(self):
        with open(self.deskora_lock, "a") as held:
            fcntl.flock(held.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            d = FakeDocker()
            r = self.deploy(d)
        self.assertEqual(r["result"], "busy")
        self.assertEqual(r["detail"], "deskora 배포 중이라 봇을 바꾸지 않았습니다. 배포가 끝난 뒤 다시 실행해 주세요.")
        self.assertEqual(d.cmds, [])

    def test_busy_when_another_bot_deploy_runs(self):
        os.makedirs(self.lock_dir, exist_ok=True)
        with open(os.path.join(self.lock_dir, "bot.lock"), "a") as held:
            fcntl.flock(held.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            d = FakeDocker()
            self.assertEqual(self.deploy(d)["result"], "busy")
        self.assertEqual(d.cmds, [])

    def test_unhealthy_rolls_back(self):
        d = FakeDocker(images={IMG(NEW): {"log": START_ON, "health": False, "restarts": 0}})
        r = self.deploy(d)
        self.assertEqual((r["result"], r["previous"]), ("rolled_back", OLD))
        self.assertEqual(d.ups(), [IMG(NEW), IMG(OLD)])
        self.assertEqual(self.state()["sha"], OLD)
        self.assertNotIn("in_progress", self.state())

    def test_rollback_that_fails_is_rollback_failed(self):
        d = FakeDocker(images={IMG(NEW): {"log": "", "health": False, "restarts": 0}})
        d.images[IMG(OLD)]["health"] = False
        self.assertEqual(self.deploy(d)["result"], "rollback_failed")
        self.assertEqual(d.ups(), [IMG(NEW), IMG(OLD)])

    def test_manager_switched_off_rolls_back(self):
        d = FakeDocker(images={IMG(NEW): {"log": START_OFF, "health": True, "restarts": 0}})
        r = self.deploy(d)
        self.assertEqual(r["result"], "rolled_back")
        self.assertIn("#manager", r["detail"])

    def test_manager_off_before_and_after_is_fine(self):
        d = FakeDocker(images={IMG(OLD): {"log": START_OFF, "health": True, "restarts": 0},
                               IMG(NEW): {"log": START_OFF, "health": True, "restarts": 0}})
        d.old_log = START_OFF
        self.assertEqual(self.deploy(d)["result"], "deployed")

    def test_restart_count_rising_is_unhealthy(self):
        d = FakeDocker(images={IMG(NEW): {"log": START_ON, "health": True, "restarts": 2}})
        self.assertEqual(self.deploy(d)["result"], "rolled_back")

    def test_crash_after_first_passing_poll_rolls_back(self):
        d = FakeDocker(images={IMG(NEW): {"log": START_ON, "health": True, "restarts_seq": [0, 1]}})
        self.assertEqual(self.deploy(d)["result"], "rolled_back")

    def test_manager_guard_survives_rotated_old_log(self):
        os.makedirs(self.lock_dir, exist_ok=True)
        with open(os.path.join(self.lock_dir, "state.json"), "w", encoding="utf-8") as f:
            json.dump({"sha": OLD, "previous": None, "manager": True}, f)
        d = FakeDocker(images={IMG(NEW): {"log": START_OFF, "health": True, "restarts": 0}})
        d.old_log = "[bot] some later line\n"
        self.assertEqual(self.deploy(d)["result"], "rolled_back")

    def test_manager_guard_uses_last_start_line(self):
        d = FakeDocker(images={IMG(NEW): {"log": START_OFF, "health": True, "restarts": 0}})
        d.old_log = START_OFF + START_ON
        self.assertEqual(self.deploy(d)["result"], "rolled_back")

    def test_no_previous_container(self):
        d = FakeDocker(current=None)
        r = self.deploy(d)
        self.assertEqual((r["result"], r["previous"]), ("deployed", None))
        d2 = FakeDocker(current=None, images={IMG(NEW): {"log": "", "health": False, "restarts": 0}})
        r2 = self.deploy(d2)
        self.assertEqual((r2["result"], r2["previous"]), ("rollback_failed", None))
        self.assertEqual(d2.ups(), [IMG(NEW)])

    def test_health_reads_logs_since_swap(self):
        # the old container's log has the start line; the new one never starts
        d = FakeDocker(images={IMG(NEW): {"log": "", "health": True, "restarts": 0}})
        self.assertEqual(self.deploy(d)["result"], "rolled_back")
        since = [c for c in d.cmds if c[:2] == ["docker", "logs"] and "--since" in c]
        self.assertTrue(since)
        self.assertTrue(all(c[c.index("--since") + 1] == "2026-12-21T12:00:00Z" for c in since))

    def test_output_never_contains_log_text(self):
        d = FakeDocker(images={IMG(NEW): {"log": "xoxb-secret-token\n", "health": False, "restarts": 0}})
        r = self.deploy(d)
        self.assertNotIn("xoxb", json.dumps(r, ensure_ascii=False))


class Timeouts(unittest.TestCase):
    def test_run_cmd_gives_up_on_a_hung_command(self):
        rc, _ = bd.run_cmd(["sleep", "5"], timeout=0.5)
        self.assertNotEqual(rc, 0)

    def test_health_fetch_has_its_own_timeout(self):
        self.assertIn("AbortSignal.timeout(", bd.HEALTH_JS)


class Main(Base):
    def call(self, argv, environ, docker):
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = bd.main(argv, environ, run=docker, sleep=lambda s: None, lock_dir=self.lock_dir,
                           deskora_lock=self.deskora_lock, tries=2, wait=0, stable=0, now=lambda: "2026-12-21T12:00:00Z")
        lines = buf.getvalue().strip().splitlines()
        self.assertEqual(len(lines), 1)
        return code, json.loads(lines[0])

    def test_main_ssh_mode_reads_original_command_and_prints_one_json_line(self):
        code, out = self.call(["--ssh"], {"SSH_ORIGINAL_COMMAND": "deploy-bot " + NEW}, FakeDocker())
        self.assertEqual((code, out["result"], out["sha"]), (0, "deployed", NEW))

    def test_exit_codes(self):
        code, out = self.call(["--ssh"], {"SSH_ORIGINAL_COMMAND": "rm -rf /"}, FakeDocker())
        self.assertEqual((code, out["result"]), (1, "rejected"))
        code, _ = self.call(["--ssh"], {"SSH_ORIGINAL_COMMAND": "deploy-bot " + NEW},
                            FakeDocker(images={IMG(NEW): {"log": "", "health": False, "restarts": 0}}))
        self.assertEqual(code, 1)
        with open(self.deskora_lock, "a") as held:
            fcntl.flock(held.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            code, out = self.call(["deploy-bot", NEW], {}, FakeDocker())
        self.assertEqual((code, out["result"]), (75, "busy"))


class WorkflowShape(unittest.TestCase):
    """bot.yml's deploy job: approval environment, forced command, key removed in the same step."""

    def job(self, name):
        path = os.path.join(os.path.dirname(__file__), "..", "..", ".github", "workflows", "bot.yml")
        text = open(path, encoding="utf-8").read()
        start = text.index(f"\n  {name}:\n")
        rest = text[start + 1:]
        nxt = [i for i in range(1, len(rest)) if rest[i - 1] == "\n" and rest[i:i + 2] == "  " and rest[i + 2].isalpha()]
        return rest[:nxt[0]] if nxt else rest

    def test_deploy_job_waits_for_bot_environment_after_image(self):
        j = self.job("deploy")
        self.assertIn("if: github.event_name == 'push'", j)
        self.assertIn("needs: image", j)
        self.assertIn("name: bot", j)
        self.assertIn("group: deploy-bot", j)
        self.assertIn("cancel-in-progress: false", j)

    def test_deploy_job_sends_only_the_forced_command_and_drops_the_key(self):
        j = self.job("deploy")
        self.assertIn('"deploy-bot $GITHUB_SHA"', j)
        self.assertIn("BOT_DEPLOY_SSH_KEY", j)
        self.assertIn("StrictHostKeyChecking=yes", j)
        ssh_at = j.index('"deploy-bot $GITHUB_SHA"')
        self.assertIn("rm -f ~/.ssh/deploy", j[ssh_at:j.index("- ", ssh_at)])

    def test_deploy_job_has_a_time_limit(self):
        self.assertIn("timeout-minutes: 15", self.job("deploy"))

    def test_approval_notice_runs_after_image(self):
        j = self.job("approval-notice")
        self.assertIn("needs: image", j)
        self.assertIn("봇 반영 승인 대기", j)


if __name__ == "__main__":
    unittest.main()
