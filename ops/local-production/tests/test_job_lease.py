"""D4: the agent's signed job lease file, and that the Rails and Identity readers honour it (offline, synthetic keys).

python3 -m unittest discover -s ops/local-production/tests -p 'test_job_lease.py'
"""
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
LP = HERE.parent
REPO = LP.parent.parent
sys.path.insert(0, str(LP / "agent"))
sys.path.insert(0, str(REPO / "services" / "identity-api"))

from billie_agent import config, jobs  # noqa: E402
from identity_api import job_guard  # noqa: E402

KEY = b"job-lease-test-key-0123456789abcdef"
VECTOR_HMAC = "hmac-sha256:2f487e39f30f21d0c99f5328ed5818becc550b29c430c65b53cbf2211dad43d4"
VECTOR_SHA = "sha256:6cc4f6bf6f4c7eea698b6d7e79d40dd16bcbfb18cf7352069cd42b0229bba27d"
def _ruby():
    explicit = os.environ.get("BILLIE_TEST_RUBY")
    if explicit:
        return explicit
    try:   # the project's ruby (.ruby-version) via mise; /usr/bin/ruby is too old for lib/
        out = subprocess.run(["mise", "which", "ruby"], cwd=str(REPO), capture_output=True, text=True, timeout=20).stdout.strip()
        if out:
            return out
    except (OSError, subprocess.SubprocessError):
        pass
    return shutil.which("ruby")


RUBY = _ruby()


class Notifier:
    def notify(self, *a, **k):
        pass


class JobLease(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="jl-"))
        self.cfg = config.Config({"BILLIE_PROD_BASE": str(self.tmp), "BILLIE_AGENT_JOB_LIST": "fx"})
        self.cfg.state.mkdir(parents=True)
        self.gate = [False, 4, 60.0]
        self.wall = [1765300000.0]
        self.logs = []
        self.r = jobs.JobRunner(self.cfg, Notifier(), lambda *a, **k: self.logs.append(a),
                                lambda name: [sys.executable, "-c", "pass"], lambda: tuple(self.gate), clock=lambda: self.wall[0])
        self.path = self.cfg.state / "job-lease.json"
        self.saved = {k: os.environ.pop(k, None) for k in ("BILLIE_JOB_LEASE_KEY", "BILLIE_JOB_LEASE_KEY_FILE")}

    def tearDown(self):
        for k, v in self.saved.items():
            if v is not None:
                os.environ[k] = v
            else:
                os.environ.pop(k, None)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def verify(self, epoch=4, now=None, env=None):
        return job_guard.verify_lease(str(self.path), epoch, self.wall[0] if now is None else now, env or {})

    def test_vectors_are_stable(self):
        self.assertEqual(jobs.lease_doc(7, True, 1765300060000, 1765300000000, KEY)["sig"], VECTOR_HMAC)
        self.assertEqual(jobs.lease_doc(7, True, 1765300060000, 1765300000000, None)["sig"], VECTOR_SHA)

    def test_closed_gate_publishes_invalid_lease_and_open_gate_a_valid_one(self):
        self.r.tick(now=self.wall[0])
        self.assertTrue(self.path.exists())
        with self.assertRaises(job_guard.Refused):
            self.verify()
        self.gate[:] = [True, 4, 60.0]
        self.r.tick(now=self.wall[0])
        lease = self.verify()
        self.assertEqual((lease["epoch"], lease["writer"], lease["writable"]), (4, "local", True))
        # monotonic remaining 60 s minus the 5 s margin
        self.assertEqual(lease["valid_until_ms"], int((self.wall[0] + 55) * 1000))
        self.assertEqual(stat.S_IMODE(os.stat(self.path).st_mode), 0o644)
        self.assertEqual([p.name for p in self.cfg.state.iterdir() if p.name.startswith(".job-lease")], [])

    def test_loss_of_lease_invalidates_the_file_at_once(self):
        self.gate[:] = [True, 4, 60.0]
        self.r.tick(now=self.wall[0])
        self.verify()
        self.gate[:] = [False, 4, 0.0]              # heartbeat failed / fence closed
        self.r.sync_lease(now=self.wall[0] + 1)
        with self.assertRaises(job_guard.Refused):
            self.verify(now=self.wall[0] + 1)
        doc = json.loads(self.path.read_text())
        self.assertFalse(doc["writable"])
        self.assertEqual(doc["writer"], "none")

    def test_explicit_revoke_hook_and_agent_stop(self):
        self.gate[:] = [True, 4, 60.0]
        self.r.tick(now=self.wall[0])
        self.assertTrue(self.r.revoke_lease("fenced", epoch=4))
        with self.assertRaises(job_guard.Refused):
            self.verify()
        self.gate[:] = [True, 5, 60.0]
        self.r.sync_lease(force=True)
        self.assertEqual(self.verify(epoch=5)["epoch"], 5)
        self.r.stop("agent stopping")
        with self.assertRaises(job_guard.Refused):
            self.verify(epoch=5)

    def test_short_remaining_time_is_not_writable_and_cap(self):
        self.gate[:] = [True, 4, 3.0]               # below the margin
        self.r.sync_lease()
        with self.assertRaises(job_guard.Refused):
            self.verify()
        self.gate[:] = [True, 4, 100000.0]
        self.r.sync_lease(force=True)
        self.assertEqual(self.verify()["valid_until_ms"], int((self.wall[0] + jobs.LEASE_MAX_S) * 1000))

    def test_wall_clock_step_forward_expires_lease_for_the_reader(self):
        self.gate[:] = [True, 4, 60.0]
        self.r.sync_lease()
        with self.assertRaises(job_guard.Refused):
            self.verify(now=self.wall[0] + 3600)   # stale or expired: never valid after the agent stops refreshing
        with self.assertRaises(job_guard.Refused):
            self.verify(now=self.wall[0] - 3600)   # clock stepped back: issued in the future

    def test_key_from_file_signs_with_hmac(self):
        kf = self.tmp / "secrets"
        kf.mkdir()
        (kf / "job-lease-key").write_text(KEY.decode() + "\n")
        self.gate[:] = [True, 4, 60.0]
        self.r.sync_lease()
        doc = json.loads(self.path.read_text())
        self.assertTrue(doc["sig"].startswith("hmac-sha256:"))
        self.assertEqual(self.verify(env={"BILLIE_JOB_LEASE_KEY": KEY.decode()})["epoch"], 4)
        with self.assertRaises(job_guard.Refused):
            self.verify()                           # reader without the key rejects an HMAC signature

    def test_tampered_file_refused(self):
        self.gate[:] = [True, 4, 60.0]
        self.r.sync_lease()
        doc = json.loads(self.path.read_text())
        doc["valid_until_ms"] += 600000
        self.path.write_text(json.dumps(doc))
        with self.assertRaises(job_guard.Refused):
            self.verify()

    def test_job_process_gets_the_signed_lease_path(self):
        self.gate[:] = [True, 4, 60.0]
        envs = []
        import subprocess as sp
        real = sp.Popen
        jobs.subprocess.Popen = lambda cmd, env=None, **k: (envs.append(env), real(cmd, env=env, **k))[1]
        try:
            self.r.tick(now=datetime_after_07())
            self.r.proc.wait(10)
        finally:
            jobs.subprocess.Popen = real
        self.assertEqual(envs[0]["BILLIE_JOB_LEASE_FILE"], str(self.path))
        self.assertEqual(envs[0]["BILLIE_JOB_EPOCH"], "4")

    @unittest.skipUnless(RUBY, "ruby not installed")
    def test_rails_reader_accepts_the_agent_file_and_refuses_revoked_or_tampered(self):
        self.gate[:] = [True, 4, 60.0]
        self.r.sync_lease(now=time.time())
        self.wall[0] = time.time()
        self.r.sync_lease(force=True)

        def rails(env_extra=None):
            env = dict(os.environ, BILLIE_JOB_EPOCH="4", BILLIE_JOB_LEASE_FILE=str(self.path), **(env_extra or {}))
            code = ("require './lib/billie_job_guard'; begin; BillieJobGuard.verify_lease!(ENV['BILLIE_JOB_LEASE_FILE'], "
                    "epoch: 4, env: ENV); puts 'OK'; rescue BillieJobGuard::Refused => e; puts 'REFUSED ' + e.message; end")
            return subprocess.run([RUBY, "-e", code], cwd=str(REPO), env=env, capture_output=True, text=True).stdout.strip()

        self.assertEqual(rails(), "OK")
        doc = json.loads(self.path.read_text())
        self.path.write_text(json.dumps(dict(doc, epoch=5)))
        self.assertTrue(rails().startswith("REFUSED"))
        self.r.revoke_lease("lost", epoch=4)
        self.assertTrue(rails().startswith("REFUSED"))


class RunServiceExports(unittest.TestCase):
    """run-service hands every app service the lease file, an epoch floor and min mode (never the key value)."""

    def run_hook(self, svc, **extra):
        tmp = Path(tempfile.mkdtemp(prefix="rs-"))
        try:
            hook_dir = tmp / "releases" / "current" / "ops" / "local-production" / "services.d"
            hook_dir.mkdir(parents=True)
            hook = hook_dir / svc
            hook.write_text("#!/bin/bash\nenv | grep '^BILLIE_JOB_' | sort\n")
            hook.chmod(0o755)
            (tmp / "state").mkdir()
            (tmp / "secrets").mkdir()
            if extra.pop("with_key", False):
                (tmp / "secrets" / "job-lease-key").write_text("k" * 40)
            if extra.pop("lease_epoch", None):
                (tmp / "state" / "job-lease.json").write_text(json.dumps({"epoch": 9}))
            env = {k: v for k, v in os.environ.items() if not k.startswith("BILLIE_")}
            env.update(BILLIE_PROD_BASE=str(tmp), **extra)
            r = subprocess.run(["/bin/bash", str(LP / "bin" / "run-service"), svc], env=env, capture_output=True, text=True, timeout=60)
            return tmp, dict(l.split("=", 1) for l in r.stdout.splitlines() if "=" in l), r
        except BaseException:
            shutil.rmtree(tmp, ignore_errors=True)
            raise

    def test_worker_gets_lease_file_min_mode_and_epoch_floor(self):
        tmp, got, r = self.run_hook("worker", lease_epoch=True, with_key=True)
        try:
            self.assertEqual(got.get("BILLIE_JOB_LEASE_FILE"), str(tmp / "state" / "job-lease.json"), r.stderr[-400:])
            self.assertEqual(got["BILLIE_JOB_EPOCH"], "9")
            self.assertEqual(got["BILLIE_JOB_EPOCH_MODE"], "min")
            self.assertEqual(got["BILLIE_JOB_LEASE_KEY_FILE"], str(tmp / "secrets" / "job-lease-key"))
            self.assertNotIn("BILLIE_JOB_LEASE_KEY", got)     # the key value never enters the environment
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_epoch_floor_defaults_to_one_and_agent_is_left_alone(self):
        tmp, got, r = self.run_hook("scheduler")
        try:
            self.assertEqual(got["BILLIE_JOB_EPOCH"], "1")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        tmp, got, r = self.run_hook("worker", BILLIE_JOB_LEASE="off")
        try:
            self.assertNotIn("BILLIE_JOB_LEASE_FILE", got)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


def datetime_after_07():
    import datetime
    return datetime.datetime(2026, 12, 9, 14, 8, tzinfo=datetime.timezone.utc).timestamp()


if __name__ == "__main__":
    unittest.main()
