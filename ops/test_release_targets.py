"""Offline tests of ops/release.sh deployment-target selection: python3 -m unittest ops/test_release_targets.py

Production is Cloud Run behind the Cloudflare Worker; Render is a preserved fallback. These prove that a deploy
without Cloud Run settings refuses instead of silently using Render, that Render is reachable only as its own
`deploy-render-fallback` stage, and that neither a Render deploy nor a private candidate can satisfy the gates
that require a Production deploy. Scratch audit folders and stub `render`/`curl` binaries only; no network."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
RELEASE = HERE / "release.sh"


def head_commit():
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=HERE, text=True).strip()


class ReleaseTargetTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.audit = self.tmp / "audit"
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        self.marker = self.tmp / "render-called"
        # Any call to the Render CLI is recorded: a Production deploy must never reach it.
        (self.bin / "render").write_text(f"#!/bin/sh\ntouch {self.marker}\necho '[]'\n")
        # curl answers nothing (status 000): stages that pass their gate then fail on the stub, offline.
        (self.bin / "curl").write_text("#!/bin/sh\nprintf ''\n")
        for tool in ("render", "curl"):
            (self.bin / tool).chmod(0o755)
        self.commit = head_commit()
        (self.audit / self.commit).mkdir(parents=True)

    def gates(self, *events):
        with open(self.audit / self.commit / "gates.jsonl", "a") as out:
            for stage, result, evidence in events:
                out.write(json.dumps({"stage": stage, "result": result, "at": "2026-12-05T00:00:00Z",
                                      "operator": "test", "evidence": evidence}, separators=(",", ":")) + "\n")

    def recorded(self):
        path = self.audit / self.commit / "gates.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def run_release(self, stage, **env):
        environment = {k: v for k, v in os.environ.items()
                       if not k.startswith(("BILLIE_CLOUD_RUN_", "BILLIE_RELEASE_"))}
        environment.update(PATH=f"{self.bin}:{os.environ['PATH']}", BILLIE_RELEASE_AUDIT=str(self.audit), BILLIE_RELEASE_TEST_ALLOW_DIRTY_TOOLING="1", **env)
        return subprocess.run([str(RELEASE), stage, self.commit], capture_output=True, text=True, env=environment,
                              timeout=60)

    def regressed(self, passed=True, commit=None):
        self.gates(("regression", "passed" if passed else "failed", "regression"))
        (self.audit / self.commit / "regression.json").write_text(
            json.dumps({"commit": commit or self.commit, "passed": passed, "suites": {}}))

    def migrated(self, regression=True):
        self.gates(("preflight", "passed", "p"))
        if regression:
            self.regressed()
        self.gates(("backup", "passed", "/b/production-20261205T000000Z.dump.gpg"),
                   ("rehearse", "passed", "r"), ("migrate", "passed", "m"))

    def test_deploy_without_cloud_run_settings_refuses_and_never_touches_render(self):
        self.migrated()
        result = self.run_release("deploy")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Production deploys to Cloud Run", result.stdout)
        self.assertIn("no Render fallback", result.stdout)
        self.assertFalse(self.marker.exists(), "the Render CLI must not be called by a Production deploy")
        self.assertEqual(self.recorded()[-1]["stage"], "deploy")
        self.assertEqual(self.recorded()[-1]["result"], "failed")

    def test_deploy_with_a_missing_settings_file_refuses(self):
        self.migrated()
        result = self.run_release("deploy", BILLIE_CLOUD_RUN_SETTINGS=str(self.tmp / "absent.json"))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("set BILLIE_CLOUD_RUN_SETTINGS", result.stdout)
        self.assertFalse(self.marker.exists())

    def test_render_target_on_the_production_stage_is_refused(self):
        self.migrated()
        result = self.run_release("deploy", BILLIE_RELEASE_TARGET="render")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("deploy-render-fallback", result.stdout)
        self.assertFalse(self.marker.exists())

    def test_render_fallback_stage_needs_migrate(self):
        result = self.run_release("deploy-render-fallback")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("gate 'migrate' has not passed", result.stderr)

    def test_a_render_fallback_deploy_does_not_satisfy_identity(self):
        self.migrated()
        self.gates(("deploy-render-fallback", "passed", "Render fallback web live at abc (NOT Production)"))
        result = self.run_release("identity")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("gate 'deploy' has not passed", result.stderr)

    def test_a_pre_change_render_deploy_record_does_not_satisfy_identity(self):
        # Before 2026-12-05 `deploy` defaulted to Render and recorded this evidence (the 9c0c8ab3 incident).
        self.migrated()
        self.gates(("deploy", "passed", "Render web live at 9c0c8ab352a3; /up 200; /account without token 401"))
        result = self.run_release("identity")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not a verified Cloud Run Production release", result.stderr)

    def test_a_private_candidate_deploy_does_not_satisfy_identity(self):
        self.migrated()
        self.gates(("deploy", "passed", "Cloud Run private rails candidate 9c0c8ab352a3 ready (not public Production)"))
        result = self.run_release("identity")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not a verified Cloud Run Production release", result.stderr)

    def test_a_verified_cloud_run_deploy_satisfies_identity(self):
        self.migrated()
        self.gates(("deploy", "passed", "Cloud Run Production 9c0c8ab352a3: rails billie-prod-rails-00020-abc …"))
        result = self.run_release("identity")
        # The gate opens; the stage itself then fails on the offline curl stub (no network in tests).
        self.assertNotIn("has not passed", result.stderr)
        self.assertNotIn("not a verified Cloud Run Production release", result.stderr)
        self.assertEqual(self.recorded()[-1]["stage"], "identity")

    def test_the_9c0c8ab3_history_needs_a_reverification_then_opens_identity(self):
        # Exactly what the 2026-12-05 audit holds: a Render `deploy passed`, two failed Cloud Run attempts, then a
        # Cloud Run pass whose evidence predates the identity-verification line.
        self.migrated()
        self.gates(("deploy", "passed", "Render web live at 9c0c8ab352a3; /up 200; /account without token 401"),
                   ("deploy", "failed", "production features NOT ready"),
                   ("deploy", "failed", "subprocess.CalledProcessError: build-release.sh"),
                   ("deploy", "passed", "public bundles verified against 9c0c8ab352a3: 21 files match"))
        self.assertIn("not a verified Cloud Run Production release", self.run_release("identity").stderr)
        self.gates(("verify-deploy", "failed", "Cloud Run release verification failed: rails: …"))
        self.assertIn("not a verified Cloud Run Production release", self.run_release("identity").stderr)
        self.gates(("verify-deploy", "passed", "Cloud Run Production 9c0c8ab352a3 (re-verified after deploy): …"))
        result = self.run_release("identity")
        self.assertNotIn("has not passed", result.stderr)
        self.assertNotIn("not a verified Cloud Run Production release", result.stderr)
        # A later Render-evidence deploy record would invalidate it again.
        self.gates(("deploy", "passed", "Render web live at 9c0c8ab352a3"))
        self.assertIn("not a verified Cloud Run Production release", self.run_release("identity").stderr)

    def test_verify_deploy_needs_a_passed_deploy(self):
        self.migrated()
        result = self.run_release("verify-deploy")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("gate 'deploy' has not passed", result.stderr)

    # --- Web acceptance is independent of the Desktop Stable chain (owner instruction 2026-12-05) ---------------
    CLOUD_RUN = "Cloud Run Production 9c0c8ab352a3: rails billie-prod-rails-00020-abc …"

    def identified(self):
        self.migrated()
        self.gates(("deploy", "passed", self.CLOUD_RUN), ("identity", "passed", "Identity https://id…: /health 200"))

    # Release readiness (owner instruction 2026-12-06): no deploy, re-verification or acceptance before the full
    # regression of the same commit has passed.
    def test_deploy_refuses_until_the_regression_has_passed(self):
        self.migrated(regression=False)
        result = self.run_release("deploy", BILLIE_CLOUD_RUN_SETTINGS="/nonexistent")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("gate 'regression' has not passed", result.stderr)
        self.assertNotIn("deploy", {e["stage"] for e in self.recorded()})

    def test_a_failed_or_foreign_regression_does_not_open_deploy(self):
        self.migrated(regression=False)
        self.regressed(passed=False)
        self.assertIn("gate 'regression' has not passed", self.run_release("deploy").stderr)
        self.gates(("regression", "passed", "regression"))  # a passed line without a matching record
        (self.audit / self.commit / "regression.json").write_text(json.dumps({"commit": "0" * 40, "passed": True}))
        self.assertIn("regression.json", self.run_release("deploy").stderr)
        (self.audit / self.commit / "regression.json").unlink()
        self.assertIn("regression.json", self.run_release("deploy").stderr)

    def test_acceptance_and_verify_deploy_also_need_the_regression(self):
        self.migrated(regression=False)
        self.gates(("deploy", "passed", self.CLOUD_RUN), ("identity", "passed", "Identity ok"))
        for stage in ("acceptance", "verify-deploy"):
            result = self.run_release(stage)
            self.assertNotEqual(result.returncode, 0, stage)
            self.assertIn("gate 'regression' has not passed", result.stderr, stage)

    def test_migrate_refuses_until_the_regression_has_passed(self):
        # The Production schema change is irreversible: it may not run ahead of the regression either.
        self.gates(("preflight", "passed", "p"), ("backup", "passed", "/b/production-20261205T000000Z.dump.gpg"),
                   ("rehearse", "passed", "r"))
        result = self.run_release("migrate")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("gate 'regression' has not passed", result.stderr)
        self.assertNotIn("migrate", {e["stage"] for e in self.recorded()})

    def test_a_stage_refuses_uncommitted_tooling(self):
        # Production stages run this checkout's ops/ scripts; an untracked or modified file there must stop them.
        self.gates(("preflight", "passed", "p"))
        probe = HERE / f".release-tooling-probe-{os.getpid()}"
        probe.write_text("uncommitted\n")
        self.addCleanup(probe.unlink)
        environment = {k: v for k, v in os.environ.items() if not k.startswith(("BILLIE_CLOUD_RUN_", "BILLIE_RELEASE_"))}
        environment.update(PATH=f"{self.bin}:{os.environ['PATH']}", BILLIE_RELEASE_AUDIT=str(self.audit))
        result = subprocess.run([str(RELEASE), "backup", self.commit], capture_output=True, text=True, env=environment, timeout=60)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("uncommitted or untracked changes under ops/", result.stderr)
        self.assertNotIn("backup", {e["stage"] for e in self.recorded()})

    def test_regression_needs_preflight(self):
        result = self.run_release("regression")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("gate 'preflight' has not passed", result.stderr)

    def test_acceptance_runs_without_stable_build_or_install(self):
        self.identified()
        result = self.run_release("acceptance")
        # The gate opens; the stage itself then fails on the offline curl stub (no network in tests).
        self.assertNotIn("has not passed", result.stderr)
        self.assertNotIn("not a verified Cloud Run Production release", result.stderr)
        self.assertEqual(self.recorded()[-1]["stage"], "acceptance")
        self.assertNotIn("install", {e["stage"] for e in self.recorded()})

    def test_acceptance_still_refuses_without_identity(self):
        self.migrated()
        self.gates(("deploy", "passed", self.CLOUD_RUN))
        result = self.run_release("acceptance")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("gate 'identity' has not passed", result.stderr)
        self.assertNotEqual(self.recorded()[-1]["stage"], "acceptance")

    def test_acceptance_still_refuses_without_a_production_deploy(self):
        self.migrated()
        self.gates(("identity", "passed", "Identity ok"))
        result = self.run_release("acceptance")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not a verified Cloud Run Production release", result.stderr)

    def test_a_render_fallback_deploy_never_satisfies_acceptance(self):
        self.migrated()
        self.gates(("deploy-render-fallback", "passed", "Render fallback web live at abc (NOT Production)"),
                   ("identity", "passed", "Identity ok"))
        self.assertIn("not a verified Cloud Run Production release", self.run_release("acceptance").stderr)
        # A later Render-evidence deploy record also invalidates a release that had passed identity.
        self.identified()
        self.gates(("deploy", "passed", "Render web live at 9c0c8ab352a3"))
        self.assertIn("not a verified Cloud Run Production release", self.run_release("acceptance").stderr)
        self.assertIn("not a verified Cloud Run Production release", self.run_release("stable-build").stderr)

    def test_recovery_needs_acceptance_but_not_install(self):
        self.identified()
        self.assertIn("gate 'acceptance' has not passed", self.run_release("recovery").stderr)
        self.gates(("acceptance", "passed", "api /up 200 …"))
        result = self.run_release("recovery")
        self.assertNotIn("has not passed", result.stderr)
        self.assertEqual(self.recorded()[-1]["stage"], "recovery")

    def test_stable_install_still_needs_stable_build(self):
        self.identified()
        self.gates(("acceptance", "passed", "api /up 200 …"), ("recovery", "passed", "rollback …"))
        result = self.run_release("install")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("gate 'stable-build' has not passed", result.stderr)

    def test_stable_build_still_needs_identity_and_stable_acceptance_needs_install(self):
        self.migrated()
        self.gates(("deploy", "passed", self.CLOUD_RUN))
        self.assertIn("gate 'identity' has not passed", self.run_release("stable-build").stderr)
        self.gates(("identity", "passed", "Identity ok"), ("stable-build", "passed", "Stable v0.9.1 built"))
        self.assertIn("gate 'install' has not passed", self.run_release("stable-acceptance").stderr)

    def test_status_lists_the_desktop_chain_after_web_recovery(self):
        result = self.run_release("status")
        self.assertEqual(result.returncode, 0)
        self.gates(("preflight", "passed", "p"))
        stages = [line.split()[0] for line in self.run_release("status").stdout.splitlines() if line.strip()]
        self.assertLess(stages.index("recovery"), stages.index("stable-build"))
        self.assertIn("stable-acceptance", stages)

    def test_status_lists_render_fallback_separately_from_deploy(self):
        self.migrated()
        self.gates(("deploy-render-fallback", "passed", "Render fallback web live"))
        result = self.run_release("status")
        self.assertEqual(result.returncode, 0)
        rows = {line.split()[0]: line for line in result.stdout.splitlines() if line.strip()}
        self.assertIn("not run", rows["deploy"])
        self.assertIn("passed", rows["deploy-render-fallback"])


if __name__ == "__main__":
    unittest.main()
