"""Offline tests of the rollback guidance ops/release.sh recovery records: python3 -m pytest ops/test_release_recovery.py

A traffic rollback also serves the old revision's environment, so the record must lead with
ops/cloud-run/rollback_check.py and offer update-traffic only for a COMPLIANT verdict (docs/operations/ROLLBACK.md).
Scratch audit and backup folders only; `gcloud` is a stub that records any call, and none may happen."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import release_harness  # noqa: E402

REPO, COMMIT = release_harness.scratch_repository()
RELEASE = REPO / "ops/release.sh"
CLOUD_RUN = "Cloud Run Production 9c0c8ab352a3: rails billie-prod-rails-00020-abc"


class RecoveryGuidanceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        self.marker = self.tmp / "gcloud-called"
        for tool, body in (("gcloud", f"touch {self.marker}; exit 1"), ("curl", "printf ''"), ("render", "echo '[]'")):
            (self.bin / tool).write_text(f"#!/bin/sh\n{body}\n")
            (self.bin / tool).chmod(0o755)
        self.commit = COMMIT
        self.audit = self.tmp / "audit"
        self.folder = self.audit / self.commit
        self.folder.mkdir(parents=True)
        backups = self.tmp / "backups"
        backups.mkdir()
        self.backup = backups / "production-20261210T000000Z.dump.gpg"
        self.backup.write_text("encrypted")
        Path(f"{self.backup}.verified.json").write_text('{"result":"passed"}')
        (self.folder / "regression.json").write_text(json.dumps({"commit": self.commit, "passed": True, "suites": {}}))
        self.gates(("preflight", "p"), ("regression", "regression"), ("backup", str(self.backup)), ("rehearse", "r"),
                   ("migrate", "m"), ("deploy", CLOUD_RUN), ("identity", "Identity ok"), ("acceptance", "api /up 200"))

    def gates(self, *events):
        with open(self.folder / "gates.jsonl", "a") as out:
            for stage, evidence in events:
                out.write(json.dumps({"stage": stage, "result": "passed", "at": "2026-12-10T00:00:00Z",
                                      "operator": "test", "evidence": evidence}, separators=(",", ":")) + "\n")

    def recovery(self):
        environment = {k: v for k, v in os.environ.items() if not k.startswith(("BILLIE_CLOUD_RUN_", "BILLIE_RELEASE_"))}
        environment.update(PATH=f"{self.bin}:{os.environ['PATH']}", BILLIE_RELEASE_AUDIT=str(self.audit))
        result = subprocess.run([str(RELEASE), "recovery", self.commit], capture_output=True, text=True,
                                env=environment, timeout=60)
        self.assertFalse(self.marker.exists(), "recovery must not call gcloud")
        last = [json.loads(line) for line in (self.folder / "gates.jsonl").read_text().splitlines()][-1]
        self.assertEqual((last["stage"], last["result"]), ("recovery", "passed"), result.stdout + result.stderr)
        return last["evidence"]

    def previous(self, name, **revisions):
        (self.folder / name).write_text(json.dumps({"previous": {
            kind: {"service": f"billie-prod-{kind}", "revision": revision} for kind, revision in revisions.items()}}))

    def assert_check_first(self, evidence, check):
        self.assertIn(f"rollback_check.py check {check}", evidence)
        self.assertIn("COMPLIANT → gcloud run services update-traffic", evidence)
        self.assertIn("REDEPLOY →", evidence)
        self.assertIn("REFUSED → do not roll back", evidence)
        # The compliance check comes before any traffic command; no unconditional update-traffic.
        self.assertLess(evidence.index("rollback_check.py check"), evidence.index("update-traffic"))
        self.assertEqual(evidence.count("update-traffic billie-prod"), 1)

    def test_the_check_names_the_revisions_this_release_replaced(self):
        self.previous("cloud-run-release.json", rails="billie-prod-rails-00019-old", identity="billie-prod-identity-00011-old")
        self.assert_check_first(self.recovery(),
                                "identity=billie-prod-identity-00011-old rails=billie-prod-rails-00019-old")

    def test_a_partial_rollout_uses_the_record_written_before_the_first_patch(self):
        self.previous("cloud-run-previous.json", rails="billie-prod-rails-00019-old", identity="billie-prod-identity-00011-old")
        self.assert_check_first(self.recovery(),
                                "identity=billie-prod-identity-00011-old rails=billie-prod-rails-00019-old")

    def test_without_a_record_the_guidance_still_requires_the_check(self):
        self.assert_check_first(self.recovery(), "rails=<revision> identity=<revision>")


if __name__ == "__main__":
    unittest.main()
