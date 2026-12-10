"""Offline tests of ops/dev-update.sh locking and its migration verdict: python3 -m pytest ops/test_dev_update.py

The script is run in a scratch repository with a scratch HOME and BILLIE_DEV_UPDATE_HOME. Stub `npm`, `ruby`,
`mise` and `osascript` stand in for the toolchain, so a run gets as far as its dependency step and stops there:
nothing is built, installed, migrated or served, and no notification is shown. No database, no network."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "dev-update.sh"
CLASSIFIER = HERE / "migration_safety.rb"
DROP = "class DropLegacy < ActiveRecord::Migration[8.1]\n  def change\n    drop_table :legacy\n  end\nend\n"
ADD = "class AddNote < ActiveRecord::Migration[8.1]\n  def change\n    add_column :users, :note, :string\n  end\nend\n"
# What a commit could do to wave its own migration through.
LENIENT = 'ARGV.each { |f| puts "#{f}: additive" }\n'


class DevUpdateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="billie-dev-update-test.")).resolve()
        self.addCleanup(self.cleanup)
        self.home = self.tmp / "home"
        self.base = self.tmp / "base"
        self.repo = self.tmp / "repo"
        stubs = self.home / ".local/bin"
        ruby = self.home / ".local/share/mise/installs/ruby/9.9.9/bin"
        for folder in (stubs, ruby, self.repo / "ops", self.repo / "clients/universal"):
            folder.mkdir(parents=True)
        self.stub(ruby / "ruby", "exit 0")
        self.stub(stubs / "npm", "sleep ${NPM_SLEEP:-0}; exit 1")   # the dependency step fails: the run stops there
        self.stub(stubs / "osascript", "exit 0")
        self.stub(stubs / "mise", "exit 1")
        # The host guard (PWA-175) reads the load and free memory: a calm host unless a test says otherwise.
        self.stub(stubs / "sysctl", 'case "$2" in vm.loadavg) echo "{ ${LOAD:-0.50} 0.40 0.30 }" ;; hw.ncpu) echo 8 ;; *) exit 1 ;; esac')
        self.stub(stubs / "memory_pressure", 'echo "System-wide memory free percentage: ${FREE:-60}%"')
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(("BILLIE_", "GIT_"))}
        self.env.update(HOME=str(self.home), BILLIE_DEV_UPDATE_HOME=str(self.base), GIT_CONFIG_GLOBAL=os.devnull,
                        GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid", GIT_COMMITTER_NAME="t",
                        GIT_COMMITTER_EMAIL="t@example.invalid")

    def cleanup(self):
        subprocess.run(["pkill", "-f", f"{self.repo}/ops/dev-update.sh"], capture_output=True)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def stub(self, path, body):
        path.write_text(f"#!/bin/sh\n{body}\n")
        path.chmod(0o755)

    def repository(self, script_text=None):
        (self.repo / "ops/dev-update.sh").write_text(script_text or SCRIPT.read_text())
        (self.repo / "ops/dev-update.sh").chmod(0o755)
        (self.repo / ".ruby-version").write_text("9.9.9\n")
        (self.repo / "clients/universal/package-lock.json").write_text("{}\n")
        self.git("init", "-q", "-b", "main", ".")
        self.commit("A")

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.repo, env=self.env, check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, message):
        (self.repo / f"{message}.txt").write_text(message)
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)

    def run_update(self, *args, **env):
        return subprocess.run([str(self.repo / "ops/dev-update.sh"), *args], env={**self.env, **env},
                              capture_output=True, text=True, timeout=120)

    def started(self):
        """A run that got past the lock records its failure at the stubbed dependency step."""
        return (self.base / "failed-reason").exists() and "npm ci failed" in (self.base / "failed-reason").read_text()

    # --- lock handoff (ops/dev-update.sh `again`) ---------------------------------------------------------------

    def handoff(self, script_text):
        """Run 1 builds commit A while B lands; it then starts run 2 for B and exits. Returns whether run 2 still
        holds lock.d one second into its own dependency step."""
        self.repository(script_text)
        first = subprocess.Popen([str(self.repo / "ops/dev-update.sh"), "run"], env={**self.env, "NPM_SLEEP": "3"},
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(1.5)
        self.commit("B")
        first.wait(timeout=60)   # run 1 exits only after run 2 holds the lock (slow_exit), and its exit trap has run
        running = subprocess.run(["pgrep", "-f", f"{self.repo}/ops/dev-update.sh run"], capture_output=True, text=True).stdout.split()
        self.assertTrue(running, "run 2 ended before the check; the scenario did not happen")
        return (self.base / "lock.d").is_dir()

    def slow_exit(self, text):
        """The same script with run 1 held up between starting run 2 and exiting until run 2 has taken the lock
        (what a loaded machine can do; without the delay run 1 nearly always exits first and the defect hides)."""
        spawn = '  (cd / && nohup nice -n 10 "$REPO/ops/dev-update.sh" run >/dev/null 2>&1 &)\n}\n'
        self.assertEqual(text.count(spawn), 1, "ops/dev-update.sh `again` changed shape; update this test")
        return text.replace(spawn, spawn.replace("&)\n}", "&)\n  for _ in $(seq 1 150); do [[ -f \"$BASE/lock.d/pid\" ]] && break; sleep 0.1; done; sleep 0.3\n}"))

    def test_the_run_that_hands_over_does_not_remove_the_new_runs_lock(self):
        self.assertTrue(self.handoff(self.slow_exit(SCRIPT.read_text())),
                        "the exiting run removed the lock of the run it had just started")

    def test_the_old_handoff_removed_the_new_runs_lock(self):
        # The defect this guards against, kept as a check that the scenario above really exercises it: with the
        # handoff as it was (lock removed but still listed for the exit trap, and no ownership check on removal).
        text = SCRIPT.read_text()
        new = 'drop_lock "$BASE/lock.d"; say "main moved'
        owned = 'mine() { [[ "$(cat "$1/pid" 2>/dev/null || true)" == "$$" ]]; }'
        self.assertEqual((text.count(new), text.count(owned)), (1, 1))
        text = text.replace(new, 'rm -rf "$BASE/lock.d"; say "main moved').replace(owned, "mine() { true; }")
        self.assertFalse(self.handoff(self.slow_exit(text)), "the pre-fix handoff no longer shows the defect")

    # --- host guard and freeze (PWA-175) ----------------------------------------------------------------------

    def deferred(self):
        path = self.base / "deferred"
        return path.read_text().strip() if path.exists() else ""

    def test_a_busy_host_defers_the_update_instead_of_building(self):
        self.repository()
        result = self.run_update("run", LOAD="20.0", BILLIE_DEV_UPDATE_LOAD_WAIT="0")
        self.assertIn("host is busy (load 20.0 on 8 cores", result.stdout)
        self.assertFalse(self.started(), "a build started on a busy host")
        self.assertIn("host busy", self.deferred())
        self.assertFalse((self.base / "lock.d").exists(), "a deferred run kept the lock")

    def test_low_free_memory_defers_the_update(self):
        self.repository()
        result = self.run_update("run", FREE="4", BILLIE_DEV_UPDATE_LOAD_WAIT="0")
        self.assertIn("free memory 4%", result.stdout)
        self.assertFalse(self.started())

    def test_a_calm_host_builds_and_clears_the_deferral(self):
        self.repository()
        self.run_update("run", LOAD="20.0", BILLIE_DEV_UPDATE_LOAD_WAIT="0")
        self.run_update("run")
        self.assertTrue(self.started())
        self.assertEqual(self.deferred(), "")

    def test_force_overrides_a_busy_host_but_not_a_freeze(self):
        self.repository()
        self.run_update("run", "--force", LOAD="20.0", BILLIE_DEV_UPDATE_LOAD_WAIT="0")
        self.assertTrue(self.started(), "--force (a person deciding) did not build on a busy host")
        (self.base / "failed-reason").unlink()
        self.assertIn("updates frozen: C11 window", self.run_update("freeze", "C11", "window").stdout)
        result = self.run_update("run", "--force")
        self.assertIn("updates are frozen (C11 window", result.stdout)
        self.assertFalse(self.started(), "a frozen host built")
        self.assertIn("frozen: C11 window", self.deferred())
        self.run_update("unfreeze")
        self.run_update("run", "--force")
        self.assertTrue(self.started())

    def test_explicit_timed_freeze_holds_until_expiry_then_builds(self):
        self.repository()
        self.assertEqual(self.run_update("freeze", "--for-minutes", "15", "maintenance").returncode, 0)
        frozen = self.base / "freeze"
        self.assertIn("expires_at=", frozen.read_text())
        result = self.run_update("run", "--force")
        self.assertIn("expires", result.stdout)
        self.assertFalse(self.started())
        frozen.write_text("maintenance\nexpires_at=1\n")
        self.run_update("run")
        self.assertTrue(self.started())

    def test_missing_probes_never_block(self):
        self.repository()
        stubs = self.home / ".local/bin"
        self.stub(stubs / "sysctl", "exit 1")
        self.stub(stubs / "memory_pressure", "exit 1")
        self.run_update("run")
        self.assertTrue(self.started())

    def test_freeze_needs_a_reason(self):
        self.repository()
        self.assertEqual(self.run_update("freeze").returncode, 2)
        self.assertFalse((self.base / "freeze").exists())

    # --- stale locks (PWA-176) ----------------------------------------------------------------------------------

    def test_a_dead_holders_lock_is_reclaimed(self):
        self.repository()
        (self.base / "lock.d").mkdir(parents=True)
        (self.base / "lock.d/pid").write_text("999999\n")
        self.run_update("run")
        self.assertTrue(self.started(), "a lock whose holder is gone blocked the update")
        self.assertFalse((self.base / "lock.d").exists())
        self.assertEqual(list(self.base.glob("lock.d.stale.*")), [])

    def test_a_live_holders_lock_is_respected(self):
        self.repository()
        (self.base / "lock.d").mkdir(parents=True)
        (self.base / "lock.d/pid").write_text(f"{os.getpid()}\n")
        result = self.run_update("run")
        self.assertIn("another update is running", result.stdout)
        self.assertFalse(self.started())
        self.assertEqual((self.base / "lock.d/pid").read_text().strip(), str(os.getpid()), "another run's lock was removed")

    def test_a_lock_without_a_pid_is_respected_while_fresh_and_reclaimed_when_old(self):
        self.repository()
        lock = self.base / "lock.d"
        lock.mkdir(parents=True)
        result = self.run_update("run")   # its holder may be between mkdir and writing the pid
        self.assertIn("another update is running", result.stdout)
        self.assertTrue(lock.is_dir())
        old = time.time() - 300
        os.utime(lock, (old, old))
        self.run_update("run")
        self.assertTrue(self.started(), "a lock whose holder died before writing its pid blocked updates for good")

    # --- migration verdict --------------------------------------------------------------------------------------

    def judge(self, snapshot_classifier, baseline, source):
        snapshot = self.tmp / "snapshot"
        shutil.rmtree(snapshot, ignore_errors=True)
        (snapshot / "ops").mkdir(parents=True)
        (snapshot / "db/migrate").mkdir(parents=True)
        (snapshot / "db/migrate/20261210120001_m.rb").write_text(source)
        if snapshot_classifier is not None:
            (snapshot / "ops/migration_safety.rb").write_text(snapshot_classifier)
        deployed = ""
        if baseline is not None:
            deployed = self.tmp / "deployed-migration_safety.rb"
            deployed.write_text(baseline)
        env = dict(self.env)
        env["PATH"] = os.environ["PATH"]
        env["HOME"] = os.environ["HOME"]   # the real Ruby (Prism) judges; nothing else of dev-update runs
        return subprocess.run(["bash", str(SCRIPT), "judge", str(snapshot), str(deployed), "db/migrate/20261210120001_m.rb"],
                              env=env, capture_output=True, text=True, timeout=120)

    @unittest.skipUnless(shutil.which("ruby") and subprocess.run(["ruby", "-e", "require 'prism'"], capture_output=True).returncode == 0,
                         "needs the project's Ruby (with Prism), as ops/test_migration_safety.py does")
    def test_a_commit_cannot_loosen_the_classifier_that_judges_its_own_migration(self):
        real = CLASSIFIER.read_text()
        cases = [
            ("destructive, same classifier", real, real, DROP, False),
            ("destructive, the commit ships a lenient classifier", LENIENT, real, DROP, False),
            ("additive, the commit ships a lenient classifier", LENIENT, real, ADD, True),
            ("additive, same classifier", real, real, ADD, True),
            ("additive, the commit ships a stricter classifier", 'puts "needs review"; exit 1\n', real, ADD, False),
            ("destructive, first deployment (no deployed classifier)", real, None, DROP, False),
            ("the snapshot has no classifier", None, real, ADD, False),
        ]
        for name, own, deployed, source, accepted in cases:
            with self.subTest(name):
                result = self.judge(own, deployed, source)
                self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)
        result = self.judge(LENIENT, real, DROP)
        self.assertIn("by the deployed classifier", result.stdout)


if __name__ == "__main__":
    unittest.main()
