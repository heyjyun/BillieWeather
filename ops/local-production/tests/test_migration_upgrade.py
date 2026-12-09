"""upgrade --dry-run / plan tests against the real repository history (read-only git, no builds, no Production access)."""
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

LP = Path(__file__).resolve().parents[1]
REPO = LP.parents[1]
CLI = str(LP / "bin" / "billie-production")


def git(*a):
    return subprocess.run(["git", "-C", str(REPO)] + list(a), capture_output=True, text=True).stdout.strip()


class UpgradePlan(unittest.TestCase):
    def setUp(self):
        self.base = Path(tempfile.mkdtemp(prefix="bwu"))
        self.env = dict(os.environ, BILLIE_PROD_BASE=str(self.base / "b"), HOME=str(self.base))

    def tearDown(self):
        shutil.rmtree(str(self.base), ignore_errors=True)

    def set_current(self, sha):
        # through deploy.save_state so the test follows whatever layout the deploy module uses
        code = ("import sys, json; sys.path.insert(0, sys.argv[1]); from billie_prod import deploy; "
                "deploy.save_state({'current': sys.argv[2], 'previous': None, 'history': [sys.argv[2]]})")
        subprocess.run(["python3", "-I", "-c", code, str(LP / "lib"), sha], env=self.env, check=True)

    def cli(self, *a):
        return subprocess.run([CLI, "upgrade"] + list(a), env=self.env, capture_output=True, text=True)

    def snapshot(self):
        return sorted(str(p.relative_to(self.base)) for p in (self.base / "b").rglob("*"))

    def test_dry_run_plan_with_migrations_changes_nothing(self):
        mig = git("log", "--diff-filter=A", "--format=%H", "-1", "--", "db/migrate")
        if not mig:
            self.skipTest("no migration in history")
        base_sha = git("rev-parse", mig + "~1")
        self.set_current(base_sha)
        before = self.snapshot()
        r = self.cli("--sha", mig, "--dry-run", "--json")
        self.assertEqual(r.returncode, 0, r.stderr)
        plan = json.loads(r.stdout)["plan"]
        self.assertEqual(plan["sha"], mig)
        self.assertEqual(plan["current"], base_sha)
        self.assertTrue(plan["rails_migrations"], "the new db/migrate file is detected")
        self.assertIn(plan["safety"]["rails"]["verdict"], ("additive", "review", "unchecked"))
        self.assertEqual(plan["policy"]["class"], "database")
        ids = [s["id"] for s in plan["steps"]]
        self.assertEqual(ids, ["gate", "backup", "deploy", "migrate-local", "migrate-neon", "restart", "health", "standby-check"])
        neon = [s for s in plan["steps"] if s["id"] == "migrate-neon"][0]
        self.assertEqual(neon["only_with"], "--neon")
        self.assertIn("ops/release.sh migrate", neon["cmd"])
        self.assertTrue(plan["cloud_steps_manual"])
        self.assertIn("rollback", plan["rollback"])
        self.assertEqual(self.snapshot(), before, "dry-run writes nothing")

    def test_plain_text_plan_and_no_cloud_commands_executed(self):
        head = git("rev-parse", "HEAD")
        older = git("rev-parse", "HEAD~25")
        self.set_current(older)
        r = self.cli("--sha", head)                 # no --apply: plan only
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("upgrade plan:", r.stdout)
        self.assertIn("plan only", r.stdout)
        self.assertIn("Cloud Run (never run by this command)", r.stdout)
        self.assertIn("billie-production deploy --sha %s" % head, r.stdout)
        self.assertFalse((self.base / "b" / "releases").exists())
        r = self.cli("--sha", head, "--apply", "--dry-run")
        self.assertEqual(r.returncode, 0)
        self.assertIn("plan only", r.stdout)

    def test_image_plan_reports_unchanged_inputs(self):
        head = git("rev-parse", "HEAD")
        self.set_current(head)           # nothing changed since the baseline
        r = self.cli("--sha", head, "--dry-run", "--json")
        plan = json.loads(r.stdout)["plan"]
        self.assertTrue(plan["images"].get("known"), plan["images"])
        self.assertFalse(plan["images"]["rails_rebuild"] or plan["images"]["identity_rebuild"])
        self.assertTrue(plan["images"]["baseline_is_guess"])
        self.assertEqual(plan["rails_migrations"], [])
        self.assertTrue(plan["steps"][3]["skip"])
        self.assertTrue(plan["cloud_steps_manual"][0].startswith("(no Cloud Run build"))

    def test_apply_refuses_unreviewed_migrations_before_touching_anything(self):
        mig = git("log", "--diff-filter=A", "--format=%H", "-1", "--", "db/migrate")
        if not mig:
            self.skipTest("no migration in history")
        self.set_current(git("rev-parse", mig + "~1"))
        plan = json.loads(self.cli("--sha", mig, "--dry-run", "--json").stdout)["plan"]
        if not plan["needs_review"]:
            self.skipTest("this migration is additive; nothing to refuse")
        r = self.cli("--sha", mig, "--apply")
        self.assertEqual(r.returncode, 2)
        self.assertIn("need review", r.stdout)
        self.assertFalse((self.base / "b" / "releases").exists())


if __name__ == "__main__":
    unittest.main()
