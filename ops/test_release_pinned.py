"""Offline tests of commit-pinned release tooling: python3 -m pytest ops/test_release_pinned.py

ops/release.sh exports ops/ and bin/ of the release commit, checks the export against the commit and runs the stage
from it. These tests prove, in throwaway repositories with stub commands, that what a stage executes is the release
commit's tooling and nothing else: not an uncommitted edit, not an untracked file, not a newer `main`, not a folder
someone points it at, and not a file changed while the stage runs; that no environment variable turns this off; that
the variables the tests themselves use to redirect records are refused in a repository that has a remote; and that
every gate records the tooling it ran. No network, no Production access."""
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

CLOUD_RUN = "Cloud Run Production 9c0c8ab352a3: rails billie-prod-rails-00020-abc"


class PinnedToolingTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="billie-pinned-test.")).resolve()
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.repo = self.tmp / "repo"
        self.commit = release_harness.new_repository(self.repo)
        self.audit = self.tmp / "audit"
        self.scratch_tmp = self.tmp / "tmp"
        self.scratch_tmp.mkdir()
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        self.marker = self.tmp / "marker"
        self.stub("gcloud", "exit 1")
        self.stub("curl", "printf ''")
        self.stub("render", "echo '[]'")

    def stub(self, name, body):
        (self.bin / name).write_text(f"#!/bin/sh\n{body}\n")
        (self.bin / name).chmod(0o755)

    def git(self, *args):
        return release_harness.git(self.repo, *args)

    def commit_all(self, message):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)
        return self.git("rev-parse", "HEAD")

    def folder(self, commit=None):
        folder = self.audit / (commit or self.commit)
        folder.mkdir(parents=True, exist_ok=True)
        return folder

    def ready_for_recovery(self, commit=None):
        """Gates and files that let `recovery` run: it records guidance and calls nothing."""
        commit = commit or self.commit
        folder = self.folder(commit)
        backups = self.tmp / "backups"
        backups.mkdir(exist_ok=True)
        backup = backups / "production-20261210T000000Z.dump.gpg"
        backup.write_text("encrypted")
        Path(f"{backup}.verified.json").write_text('{"result":"passed"}')
        (folder / "regression.json").write_text(json.dumps({"commit": commit, "passed": True, "suites": {}}))
        with open(folder / "gates.jsonl", "a") as out:
            for stage, evidence in (("preflight", "p"), ("regression", "regression"), ("backup", str(backup)),
                                    ("rehearse", "r"), ("migrate", "m"), ("deploy", CLOUD_RUN),
                                    ("identity", "Identity ok"), ("acceptance", "api /up 200")):
                out.write(json.dumps({"stage": stage, "result": "passed", "at": "2026-12-10T00:00:00Z",
                                      "operator": "test", "evidence": evidence}, separators=(",", ":")) + "\n")

    def run_release(self, stage, commit=None, script=None, audit=True, **env):
        environment = {k: v for k, v in os.environ.items() if not k.startswith(("BILLIE_CLOUD_RUN_", "BILLIE_RELEASE_"))}
        environment.update(PATH=f"{self.bin}:{os.environ['PATH']}", TMPDIR=str(self.scratch_tmp), MARKER=str(self.marker))
        if audit:
            environment["BILLIE_RELEASE_AUDIT"] = str(self.audit)
        environment.update(env)
        return subprocess.run([str(script or self.repo / "ops/release.sh"), stage, commit or self.commit],
                              capture_output=True, text=True, env=environment, timeout=120)

    def recorded(self, commit=None):
        path = self.audit / (commit or self.commit) / "gates.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def last(self, commit=None):
        return self.recorded(commit)[-1]

    def plant(self, text='touch "$MARKER"\n'):
        """release-targets.env is sourced by every stage: a line added to it runs if, and only if, that copy runs."""
        with open(self.repo / "ops/release-targets.env", "a") as out:
            out.write(text)

    # --- what runs is the commit's tooling ---------------------------------------------------------------------

    def test_an_uncommitted_edit_to_the_tooling_is_not_executed(self):
        self.ready_for_recovery()
        self.plant()
        result = self.run_release("recovery")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(self.marker.exists(), "the checkout's edited ops/release-targets.env was executed")
        self.assertEqual((self.last()["stage"], self.last()["result"]), ("recovery", "passed"))

    def test_an_uncommitted_edit_to_the_stage_script_is_not_executed(self):
        self.ready_for_recovery()
        script = self.repo / "ops/release.sh"
        script.write_text(script.read_text().replace('stage_recovery() {\n', 'stage_recovery() {\n  touch "$MARKER"\n', 1))
        self.assertIn('touch "$MARKER"', script.read_text())
        result = self.run_release("recovery")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(self.marker.exists(), "the checkout's edited stage body was executed")
        self.assertIn("launcher differs", self.last()["tooling"])

    def test_an_untracked_file_in_the_checkout_is_not_part_of_the_run(self):
        self.ready_for_recovery()
        # A module dropped next to the tools would be imported by `python3 ops/...` if the checkout were executed.
        (self.repo / "ops/json.py").write_text(f"open({str(self.marker)!r}, 'w').close()\nraise SystemExit('shadowed')\n")
        result = self.run_release("classify")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertRegex(result.stdout, r"^(database|application)")
        self.assertFalse(self.marker.exists(), "an untracked file in the checkout's ops/ was executed")

    def test_no_variable_makes_a_stage_run_the_checkout(self):
        self.ready_for_recovery()
        self.plant()
        for name in ("BILLIE_RELEASE_TEST_ALLOW_DIRTY_TOOLING", "BILLIE_RELEASE_ALLOW_DIRTY_TOOLING", "BILLIE_RELEASE_UNPINNED",
                     "BILLIE_RELEASE_TEST"):
            with self.subTest(name):
                self.run_release("recovery", **{name: "1"})
                self.assertFalse(self.marker.exists(), f"{name}=1 made the stage run the checkout's tooling")

    def test_each_commit_runs_its_own_tooling_when_main_has_moved_on(self):
        older = self.commit
        self.plant()
        newer = self.commit_all("tooling changed after the release commit")
        self.ready_for_recovery(older)
        self.ready_for_recovery(newer)
        result = self.run_release("recovery", older)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(self.marker.exists(), "a stage of the older commit ran the newer checkout's tooling")
        self.assertIn(f"commit {older} ", self.last(older)["tooling"])
        result = self.run_release("recovery", newer)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(self.marker.exists(), "a stage of the newer commit did not run that commit's tooling")
        self.assertIn(f"commit {newer} ", self.last(newer)["tooling"])

    def test_every_gate_records_the_tooling_commit_and_trees(self):
        self.ready_for_recovery()
        self.run_release("recovery")
        tooling = self.last()["tooling"]
        self.assertIn(f"commit {self.commit} ", tooling)
        self.assertIn(f"ops tree {self.git('rev-parse', self.commit + ':ops')}", tooling)
        self.assertIn(f"bin tree {self.git('rev-parse', self.commit + ':bin')}", tooling)
        self.assertIn("exported and verified", tooling)
        self.assertIn("launcher identical", tooling)

    def test_a_failed_gate_records_the_tooling_too(self):
        result = self.run_release("backup")  # preflight has not passed: refused before any stage body
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("gate 'preflight' has not passed", result.stderr)
        self.folder()
        with open(self.folder() / "gates.jsonl", "a") as out:
            out.write(json.dumps({"stage": "migrate", "result": "passed", "at": "x", "operator": "t", "evidence": "m"}, separators=(",", ":")) + "\n")
        result = self.run_release("deploy-render-fallback")  # runs and fails offline (no Render credentials)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.last()["stage"], self.last()["result"]), ("deploy-render-fallback", "failed"))
        self.assertIn(f"commit {self.commit} ", self.last()["tooling"])

    def test_the_export_is_removed_after_the_stage(self):
        self.ready_for_recovery()
        self.run_release("recovery")
        self.run_release("backup", "0" * 40)   # unknown commit: refused by the launcher
        self.assertEqual([p.name for p in self.scratch_tmp.glob("billie-release-tooling.*")], [])

    def test_tools_in_the_export_read_the_real_repository(self):
        # classify (ops/release_policy.py) needs history; from the export it must find the repository, not fail.
        result = self.run_release("classify")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertRegex(result.stdout, r"^(database|application)")

    def test_status_reads_the_record_without_exporting(self):
        self.ready_for_recovery()
        result = self.run_release("status")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("acceptance", result.stdout)

    # --- tools started from the export find the repository, and only from an export ------------------------------

    def export(self):
        out = self.tmp / "export"
        out.mkdir()
        archive = subprocess.Popen(["git", "-C", str(self.repo), "archive", self.commit, "--", "ops", "bin"], stdout=subprocess.PIPE)
        subprocess.run(["tar", "-x", "-C", str(out)], stdin=archive.stdout, check=True)
        self.assertEqual(archive.wait(), 0)
        return out

    def clean_env(self, **extra):
        env = {k: v for k, v in os.environ.items() if not k.startswith(("BILLIE_", "GIT_"))}
        env.update(extra)
        return env

    def test_build_plan_from_the_export_reads_the_repository(self):
        export = self.export()
        command = [str(export / "ops/cloud-run/build-release.sh"), self.commit, self.commit, self.commit, "--plan"]
        result = subprocess.run(command, capture_output=True, text=True, env=self.clean_env(BILLIE_RELEASE_REPO=str(self.repo)))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.split(), ["rails", self.commit, "identity", self.commit])
        result = subprocess.run(command, capture_output=True, text=True, env=self.clean_env())
        self.assertNotEqual(result.returncode, 0, "without the repository an export cannot plan a build")

    def test_the_regression_script_from_the_export_reads_the_repository(self):
        export = self.export()
        audit = self.folder()
        command = [str(export / "ops/release_regression.sh"), self.commit, str(audit)]
        env = self.clean_env(BILLIE_RELEASE_REPO=str(self.repo), BILLIE_RUBY_BIN=str(self.tmp / "no-ruby"))
        result = subprocess.run(command, capture_output=True, text=True, env=env)
        # It found the commit (in the repository) and stopped at the first missing tool, before running anything.
        self.assertIn(f"regression: Ruby for {self.commit} not found", result.stdout + result.stderr)
        result = subprocess.run(command, capture_output=True, text=True, env=self.clean_env(BILLIE_RUBY_BIN=str(self.tmp / "no-ruby")))
        self.assertIn("unknown commit", result.stdout + result.stderr)

    def test_python_tools_use_the_named_repository_only_from_an_export(self):
        export = self.export()
        other = self.tmp / "other"
        other.mkdir()
        probe = ("import sys; sys.path.insert(0, sys.argv[1]); import release_policy, release_db; "
                 "print(release_policy.ROOT); print(release_db.REPO)")
        # From an export: the repository release.sh names.
        out = subprocess.check_output([sys.executable, "-B", "-c", probe, str(export / "ops")], text=True,
                                      env=self.clean_env(BILLIE_RELEASE_REPO=str(self.repo)))
        self.assertEqual(out.split(), [str(self.repo), str(self.repo)])
        # From a checkout: its own repository, whatever the variable says.
        out = subprocess.check_output([sys.executable, "-B", "-c", probe, str(self.repo / "ops")], text=True,
                                      env=self.clean_env(BILLIE_RELEASE_REPO=str(other)))
        self.assertEqual(out.split(), [str(self.repo), str(self.repo)])

    # --- the pinning cannot be faked or stepped around -----------------------------------------------------------

    def test_pointing_the_pinned_root_at_the_checkout_is_refused(self):
        self.ready_for_recovery()
        self.plant()
        result = self.run_release("recovery", BILLIE_RELEASE_PINNED_ROOT=str(self.repo), BILLIE_RELEASE_REPO=str(self.repo),
                                  BILLIE_RELEASE_PINNED_COMMIT=self.commit)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("never set it by hand", result.stderr)
        self.assertFalse(self.marker.exists())
        self.assertNotIn("recovery", {e["stage"] for e in self.recorded()})

    def test_a_hand_made_export_with_a_changed_file_is_refused(self):
        self.ready_for_recovery()
        fake = self.tmp / "billie-release-tooling.handmade"
        fake.mkdir()
        shutil.copytree(self.repo / "ops", fake / "ops")
        shutil.copytree(self.repo / "bin", fake / "bin")
        with open(fake / "ops/release-targets.env", "a") as out:
            out.write('touch "$MARKER"\n')
        result = self.run_release("recovery", script=fake / "ops/release.sh", BILLIE_RELEASE_PINNED_ROOT=str(fake),
                                  BILLIE_RELEASE_REPO=str(self.repo), BILLIE_RELEASE_PINNED_COMMIT=self.commit)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not match", result.stderr)
        self.assertIn("modified: ops/release-targets.env", result.stderr)
        self.assertFalse(self.marker.exists())
        self.assertNotIn("recovery", {e["stage"] for e in self.recorded()})

    def test_a_hand_made_export_with_an_extra_file_or_for_another_commit_is_refused(self):
        self.ready_for_recovery()
        fake = self.tmp / "billie-release-tooling.extra"
        fake.mkdir()
        shutil.copytree(self.repo / "ops", fake / "ops")
        shutil.copytree(self.repo / "bin", fake / "bin")
        pinned = dict(script=fake / "ops/release.sh", BILLIE_RELEASE_PINNED_ROOT=str(fake), BILLIE_RELEASE_REPO=str(self.repo))
        result = self.run_release("recovery", BILLIE_RELEASE_PINNED_COMMIT="1" * 40, **pinned)
        self.assertIn("made for another commit", result.stderr)
        (fake / "ops/sitecustomize.py").write_text("raise SystemExit('extra')\n")
        result = self.run_release("recovery", BILLIE_RELEASE_PINNED_COMMIT=self.commit, **pinned)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not in the commit: ops/sitecustomize.py", result.stderr)
        self.assertNotIn("recovery", {e["stage"] for e in self.recorded()})

    def test_tooling_changed_while_the_stage_runs_fails_the_gate(self):
        # The export is read-only and private; if something changes it anyway, the run is not evidence for the commit.
        self.stub("curl", 'f="$BILLIE_RELEASE_PINNED_ROOT/ops/release-targets.env"; chmod u+w "$f" "$(dirname "$f")"; '
                          'echo "# changed mid-stage" >>"$f"; printf 200')
        folder = self.folder()
        (folder / "regression.json").write_text(json.dumps({"commit": self.commit, "passed": True, "suites": {}}))
        with open(folder / "gates.jsonl", "a") as out:
            for stage, evidence in (("regression", "r"), ("deploy", CLOUD_RUN)):
                out.write(json.dumps({"stage": stage, "result": "passed", "at": "x", "operator": "t", "evidence": evidence}, separators=(",", ":")) + "\n")
        result = self.run_release("identity")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.last()["stage"], self.last()["result"]), ("identity", "failed"))
        self.assertIn("pinned tooling changed while identity ran", self.last()["evidence"])
        self.assertIn("modified: ops/release-targets.env", self.last()["evidence"])

    # --- test-only redirects cannot reach a real release ---------------------------------------------------------

    def test_redirect_variables_are_refused_in_a_repository_with_a_remote(self):
        self.ready_for_recovery()
        before = (self.folder() / "gates.jsonl").read_text()
        self.git("remote", "add", "origin", "https://example.invalid/BillieWeather.git")
        for name in ("BILLIE_RELEASE_AUDIT", "BILLIE_RELEASE_BACKUPS", "BILLIE_INSTALL_APP", "BILLIE_INSTALL_DATA",
                     "BILLIE_INSTALL_BACKUPS", "BILLIE_RENDER_FALLBACK_URL"):
            with self.subTest(name):
                home = self.tmp / f"home-{name}"
                home.mkdir()
                result = self.run_release("recovery", audit=False, HOME=str(home), **{name: str(self.audit)})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"{name} is only honoured in a scratch repository", result.stderr)
                self.assertEqual(list(home.iterdir()), [], "a refused run must not create an audit folder")
        self.assertEqual((self.folder() / "gates.jsonl").read_text(), before, "forged gates in a redirected audit were used")

    def test_without_redirects_a_repository_with_a_remote_uses_the_real_audit_location(self):
        self.git("remote", "add", "origin", "https://example.invalid/BillieWeather.git")
        home = self.tmp / "home"
        home.mkdir()
        result = self.run_release("backup", audit=False, HOME=str(home))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("gate 'preflight' has not passed", result.stderr)
        self.assertTrue((home / "BillieWeather-Releases/audit" / self.commit / "gates.jsonl").exists())

    # --- commits older than pinning ------------------------------------------------------------------------------

    def older_commit(self):
        """A history whose first commit carries an ops/release.sh from before pinning."""
        old = self.tmp / "old"
        release_harness.git(self.tmp, "init", "-q", "-b", "main", str(old))
        (old / "ops").mkdir()
        (old / "bin").mkdir()
        (old / "ops/release.sh").write_text('#!/bin/sh\ntouch "$MARKER"\n')
        (old / "bin/keep").write_text("x\n")
        release_harness.git(old, "add", "-A")
        release_harness.git(old, "commit", "-q", "-m", "before pinning")
        first = release_harness.git(old, "rev-parse", "HEAD")
        shutil.rmtree(old / "ops")
        shutil.rmtree(old / "bin")
        shutil.copytree(self.repo / "ops", old / "ops")
        shutil.copytree(self.repo / "bin", old / "bin")
        release_harness.git(old, "add", "-A")
        release_harness.git(old, "commit", "-q", "-m", "pinned tooling")
        self.repo = old
        return first

    def test_an_older_commit_cannot_run_a_changing_stage(self):
        first = self.older_commit()
        for stage in ("preflight", "regression", "backup", "rehearse", "migrate", "deploy", "deploy-render-fallback",
                      "stable-build", "install"):
            with self.subTest(stage):
                result = self.run_release(stage, first)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("older than commit-pinned release tooling", result.stderr)
        self.assertFalse(self.marker.exists(), "the older commit's own script was executed")
        self.assertEqual(self.recorded(first), [])

    def test_an_older_commit_can_still_be_closed_with_read_only_stages_from_a_clean_checkout(self):
        first = self.older_commit()
        self.ready_for_recovery(first)
        result = self.run_release("recovery", first)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("not pinned", self.last(first)["tooling"])
        self.assertIn(self.git("rev-parse", "HEAD"), self.last(first)["tooling"])
        (self.repo / "ops/untracked-probe").write_text("x\n")
        result = self.run_release("recovery", first)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("uncommitted or untracked changes under ops/", result.stderr)


if __name__ == "__main__":
    unittest.main()
