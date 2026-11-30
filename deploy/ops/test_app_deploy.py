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


if __name__ == "__main__":
    unittest.main()
