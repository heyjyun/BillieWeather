"""Security hardening of the local Production runtime (no root, no PostgreSQL needed, no Production access).

    python3 -m unittest discover -s ops/local-production/tests -v

Covers: strict env-file parsing in run-service (no shell evaluation), per-service credential copies, the backup tee
pipeline (no deadlock when every consumer dies), the flock-based backup lock, stale scratch-restore purge, and the
privileged-setup plan (two accounts, per-service UserName, releases/current, root-owned launchd log files).
"""
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

LP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(LP / "lib"))
from billie_prod import envfile  # noqa: E402


class EnvFile(unittest.TestCase):
    def test_configure_format_round_trips(self):
        quote = lambda v: "'" + v.replace("'", "'\\''") + "'"  # noqa: E731  (configure.shell_quote)
        vals = {"A": "plain", "B": "it's $(touch /tmp/x) `id` ; | & > \"q\"", "C": "line1\nline2\n", "D": ""}
        text = "# comment\n" + "".join("%s=%s\n" % (k, quote(v)) for k, v in vals.items()) + "export E=simple\nF=\"dq \\$HOME\"\n"
        got = {k: v for k, v, _ in envfile.parse(text)}
        self.assertEqual(got, dict(vals, E="simple", F="dq $HOME"))

    def test_rejects_anything_the_shell_would_evaluate(self):
        for bad in ("X=$(touch /tmp/pwned)\n", "X=`id`\n", "X=a;b\n", 'X="$HOME"\n', "X=a b\n", "X='unterminated\n",
                    "not an assignment\n", "1X=a\n", "X[$(id)]=1\n"):
            with self.assertRaises(envfile.ParseError, msg=bad):
                envfile.parse(bad)

    def test_cli_defaults_and_denylist(self):
        d = tempfile.mkdtemp()
        try:
            a, b = Path(d, "a.env"), Path(d, "b.env")
            a.write_text("KEEP=from-file\nNEW=1\nPATH=/evil\nDYLD_INSERT_LIBRARIES=/evil.dylib\nPGPASSFILE=/x\n")
            b.write_text("NEW=2\n")
            env = dict(os.environ, KEEP="from-env")
            r = subprocess.run([sys.executable, "-I", str(LP / "lib/billie_prod/envfile.py"), "--defaults", str(a), str(b)],
                               env=env, capture_output=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            recs = r.stdout.split(b"\0")[:-1]
            self.assertEqual(recs, [b"NEW=1", b"__BILLIE_ENV_OK__=1"])
            self.assertIn(b"PATH ignored", r.stderr)
            Path(d, "c.env").write_text("X=$(id)\n")
            r = subprocess.run([sys.executable, "-I", str(LP / "lib/billie_prod/envfile.py"), str(Path(d, "c.env"))], capture_output=True)
            self.assertEqual(r.returncode, 1)
            self.assertNotIn(b"__BILLIE_ENV_OK__", r.stdout)
            self.assertIn(b"line 1", r.stderr)
        finally:
            shutil.rmtree(d)


class RunService(unittest.TestCase):
    """run-service in a scratch base with a fake release whose worker hook dumps its environment."""

    def setUp(self):
        self.base = Path(tempfile.mkdtemp(prefix="bprs"))
        rel = self.base / "releases" / ("a" * 40)
        hook = rel / "ops" / "local-production" / "services.d" / "worker"
        hook.parent.mkdir(parents=True)
        self.out = self.base / "env.json"
        hook.write_text("#!/bin/bash\n%s -c 'import json,os,sys; json.dump(dict(os.environ), open(sys.argv[1], \"w\"))' %s\n"
                        % (sys.executable, self.out))
        hook.chmod(0o755)
        os.symlink("a" * 40, str(self.base / "releases" / "current"))
        (self.base / "secrets" / "db").mkdir(parents=True)
        self.pwned = self.base / "pwned"

    def tearDown(self):
        shutil.rmtree(str(self.base), ignore_errors=True)

    def run_worker(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("BILLIE_")}
        env["BILLIE_PROD_BASE"] = str(self.base)
        return subprocess.run(["bash", str(LP / "bin" / "run-service"), "worker"], env=env, capture_output=True, text=True, timeout=60)

    def test_command_substitution_in_secret_is_not_executed(self):
        (self.base / "secrets" / "evil.env").write_text("X=$(touch %s)\n" % self.pwned)
        r = self.run_worker()
        self.assertEqual(r.returncode, 1, r.stderr)
        self.assertIn("refusing to start", r.stderr)
        self.assertFalse(self.pwned.exists())
        self.assertFalse(self.out.exists())

    def test_quoted_values_literal_and_private_pgpass_copy(self):
        (self.base / "secrets" / "app.env").write_text("SECRET_KEY_BASE='a$(touch %s)b'\nPGPASSFILE=/etc/passwd\n" % self.pwned)
        src = self.base / "secrets" / "db" / "rails.pgpass"
        src.write_text("127.0.0.1:5433:*:billie_rails_runtime:%s\n" % ("ab" * 24))
        src.chmod(0o640)
        r = self.run_worker()
        self.assertEqual(r.returncode, 0, r.stderr)
        env = json.loads(self.out.read_text())
        self.assertEqual(env["SECRET_KEY_BASE"], "a$(touch %s)b" % self.pwned)
        self.assertFalse(self.pwned.exists())
        p = Path(env["PGPASSFILE"])
        self.assertEqual(p.parent, self.base / "run" / "pgpass")
        self.assertEqual(oct(p.stat().st_mode & 0o777), "0o600")
        self.assertEqual(p.read_text(), src.read_text())


class Backup(unittest.TestCase):
    def setUp(self):
        self.base = Path(tempfile.mkdtemp(prefix="bpbk"))
        os.environ["BILLIE_PROD_BASE"] = str(self.base)
        sys.path.insert(0, str(LP / "backup"))
        for m in ("backup", "bkcommon"):
            sys.modules.pop(m, None)
        import backup
        import bkcommon
        self.backup, self.bk = backup, bkcommon

    def tearDown(self):
        os.environ.pop("BILLIE_PROD_BASE", None)
        shutil.rmtree(str(self.base), ignore_errors=True)

    def test_tee_pipeline_does_not_deadlock_when_all_sinks_die(self):
        P = subprocess.PIPE
        t0 = time.time()
        src = subprocess.Popen(["yes", "x" * 1000], stdout=P, stderr=P)
        sinks = [("a", subprocess.Popen(["false"], stdin=P, stdout=subprocess.DEVNULL, stderr=P)),
                 ("b", subprocess.Popen(["sh", "-c", "head -c 10 >/dev/null; exit 3"], stdin=P, stdout=subprocess.DEVNULL, stderr=P))]
        total, rcs, errs = self.backup.tee_pipeline(src, sinks)
        self.assertLess(time.time() - t0, 30)
        self.assertNotEqual(rcs["source"], 0)
        self.assertNotEqual(rcs["a"], 0)
        self.assertEqual(rcs["b"], 3)

    def test_tee_pipeline_success(self):
        P = subprocess.PIPE
        src = subprocess.Popen(["sh", "-c", "head -c 3000000 /dev/zero"], stdout=P, stderr=P)
        sinks = [(n, subprocess.Popen(["sh", "-c", "wc -c >/dev/null"], stdin=P, stdout=subprocess.DEVNULL, stderr=P)) for n in "ab"]
        total, rcs, _ = self.backup.tee_pipeline(src, sinks)
        self.assertEqual(total, 3000000)
        self.assertEqual(set(rcs.values()), {0})

    def test_lock_is_exclusive_and_released_when_the_holder_dies(self):
        lockfile = self.bk.BACKUPS.parent / "backup.lock"
        lockfile.parent.mkdir(parents=True)
        (lockfile).mkdir()                         # legacy directory lock is replaced
        fd = self.backup.lock()                    # takes over the legacy dir
        self.backup.unlock(fd)
        holder = subprocess.Popen([sys.executable, "-c", "import fcntl,os,sys,time; fd=os.open(sys.argv[1], os.O_RDWR); "
                                   "fcntl.flock(fd, fcntl.LOCK_EX); os.pwrite(fd, str(os.getpid()).encode(), 0); print('locked', flush=True); time.sleep(60)",
                                   str(lockfile)], stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(holder.stdout.readline().strip(), "locked")
            with self.assertRaises(self.backup.Failure) as cm:
                self.backup.lock()
            self.assertEqual(cm.exception.kind, "backup-busy")
            self.assertIn(str(holder.pid), str(cm.exception))
        finally:
            holder.send_signal(signal.SIGKILL)
            holder.wait()
        fd = self.backup.lock()                    # kernel released the dead holder's lock: no stale-lock cleanup needed
        self.backup.unlock(fd)

    def test_stale_scratch_purged_and_parent_private(self):
        parent = self.base / "backups" / "scratch"
        parent.mkdir(parents=True)
        os.chmod(str(parent), 0o755)
        dead = subprocess.Popen(["true"]); dead.wait()
        stale = parent / "scratch-dead"; stale.mkdir(); (stale / "owner.pid").write_text(str(dead.pid))
        (stale / "plaintext.dump").write_text("PGDMP secret rows")
        live = parent / "scratch-live"; live.mkdir(); (live / "owner.pid").write_text(str(os.getpid()))
        fresh = parent / "scratch-fresh"; fresh.mkdir()
        old = parent / "scratch-old"; old.mkdir(); os.utime(str(old), (time.time() - 3600, time.time() - 3600))
        self.bk.private_dir(parent)
        removed = self.bk.purge_stale_scratch(parent)
        self.assertEqual(sorted(removed), ["scratch-dead", "scratch-old"])
        self.assertTrue(live.exists() and fresh.exists())
        self.assertEqual(oct(parent.stat().st_mode & 0o777), "0o700")


@unittest.skipUnless(sys.platform == "darwin" and shutil.which("dscl"), "macOS only")
class PrivilegedSetupPlan(unittest.TestCase):
    def test_dry_run_plan(self):
        emit = tempfile.mkdtemp(prefix="bpps")
        try:
            r = subprocess.run(["bash", str(LP / "bin" / "privileged-setup.sh"), "--dry-run"], capture_output=True, text=True,
                               env=dict(os.environ, BILLIE_SETUP_EMIT_DIR=emit), timeout=120)
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            self.assertIn("dry run: nothing changed", r.stdout)
            import plistlib
            for s in ("postgres", "rails", "identity", "worker", "scheduler", "tunnel", "ocr", "agent"):
                with open(os.path.join(emit, "com.billieweather.prod.%s.plist" % s), "rb") as fh:
                    pl = plistlib.load(fh)
                want = "_billiepg" if s in ("postgres", "agent") else "_billieprod"
                self.assertEqual((pl["UserName"], pl["GroupName"]), (want, want), s)
                self.assertEqual(pl["ProgramArguments"][1], "/Library/BillieWeather/production/releases/current/ops/local-production/bin/run-service")
                self.assertEqual(pl["StandardOutPath"], "/Library/Logs/BillieWeather/prod-%s.log" % s)
                self.assertEqual(pl["StandardErrorPath"], pl["StandardOutPath"])
            sud = Path(emit, "billieweather-production.sudoers").read_text()
            self.assertRegex(sud, r"\n\S+ ALL=\(_billieprod,_billiepg\) NOPASSWD: ALL\n")
            self.assertNotIn("(root) NOPASSWD: ALL", sud)
            plan = r.stdout
            self.assertIn("chown -h _billiepg:_billiepg /Library/BillieWeather/production/pgdata", plan)
            self.assertIn("chmod -h 0700 /Library/BillieWeather/production/control", plan)
            self.assertIn("chown -h _billiepg:_billieprod /Library/BillieWeather/production/state", plan)
            self.assertIn("chown -h root:wheel /Library/Logs/BillieWeather", plan)
        finally:
            shutil.rmtree(emit, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()


class PrivilegedSetupSymlinkGuard(unittest.TestCase):
    """Root never chowns/chmods through a symlink a service account could plant (e.g. backups/scratch -> /etc/...)."""

    def test_mkd_refuses_symlinks(self):
        import re, subprocess, tempfile
        script = Path(__file__).resolve().parents[1] / "bin" / "privileged-setup.sh"
        body = re.search(r"^mkd\(\) \{.*?^\}", script.read_text(), re.S | re.M).group(0)
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            (t / "base" / "backups").mkdir(parents=True)
            (t / "target").mkdir()
            (t / "base" / "backups" / "scratch").symlink_to(t / "target")
            (t / "lp").symlink_to(t / "target")

            def mkd(path):
                return subprocess.run(["bash", "-c", f'set -euo pipefail; run(){{ echo "+ $*"; }}; {body}\nmkd "$1" u:g 0700',
                                       "_", str(path)], capture_output=True, text=True)
            r = mkd(t / "base" / "backups" / "scratch")
            self.assertNotEqual(r.returncode, 0); self.assertIn("is a symlink", r.stderr)
            r = mkd(t / "lp" / "sub")
            self.assertNotEqual(r.returncode, 0); self.assertIn("is a symlink", r.stderr)
            r = mkd(t / "base" / "fresh")
            self.assertEqual(r.returncode, 0); self.assertIn("chown -h u:g", r.stdout)
