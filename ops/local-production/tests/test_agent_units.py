"""Unit tests of the Mac agent (no PostgreSQL needed except where noted). Run with a python that has psycopg 3:

    services/identity-api/.venv/bin/python -m unittest discover -s ops/local-production/tests -p 'test_agent_*.py' -v
"""
import datetime
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent_testlib as T  # noqa: E402

sys.path.insert(0, str(T.AGENT_DIR))
from billie_agent import config, control, jobs, lease, monitor, notify, sync_sched  # noqa: E402

REPO = T.LP.parents[1]


class Hmac(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node"), "node not installed")
    def test_signature_matches_worker_mjs(self):
        """The Python signer produces exactly what ops/cloudflare/worker.mjs verifies."""
        body = json.dumps({"renew": True, "writable": True, "health": {"rails": True}}, separators=(",", ":"))
        args = ["k" * 40, "POST", "/__billie/edge/v1/heartbeat", "1765280000000", "abcdefghijklmnop_-123", body]
        js = ("import('%s').then(async m => { const a = JSON.parse(process.argv[1]); "
              "console.log(await m.sign(...a)); })" % (REPO / "ops" / "cloudflare" / "worker.mjs").as_uri())
        r = subprocess.run(["node", "--input-type=module", "-e", js, json.dumps(args)], capture_output=True, text=True,
                           timeout=30)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.strip(), control.sign(args[0], args[1], args[2], args[3], args[4], body.encode()))


class Control(unittest.TestCase):
    def setUp(self):
        self.fc = T.FakeCoordinator()
        self.tmp = Path(tempfile.mkdtemp())

    def tearDown(self):
        self.fc.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_heartbeat_ok_and_strictly_increasing_timestamps(self):
        c = control.ControlClient(self.fc.url, T.KEY, self.tmp / "c.json", timeout=2)
        for _ in range(5):
            ans = c.heartbeat({"renew": True, "writable": False, "health": {}})
            self.assertTrue(ans["lease_granted"])
        tss = [t for t in [json.loads((self.tmp / "c.json").read_text())["last_ts"]]]
        self.assertTrue(tss[0] >= int(time.time() * 1000) - 5000)
        # a client restarted with the persisted state keeps increasing even if the clock went back
        c2 = control.ControlClient(self.fc.url, T.KEY, self.tmp / "c.json", timeout=2)
        c2.offset_ms = -40000
        self.assertTrue(c2.heartbeat({"renew": True})["lease_granted"])

    def test_wrong_key_is_401_and_errors_never_grant(self):
        c = control.ControlClient(self.fc.url, "x" * 48, timeout=2)
        with self.assertRaises(control.ControlError) as e:
            c.heartbeat({"renew": True})
        self.assertEqual(e.exception.status, 401)
        self.fc.set(down="503")
        with self.assertRaises(control.ControlError) as e:
            control.ControlClient(self.fc.url, T.KEY, timeout=2).status()
        self.assertEqual(e.exception.status, 503)
        self.fc.set(down="refuse")
        with self.assertRaises(control.ControlError):
            control.ControlClient(self.fc.url, T.KEY, timeout=2).heartbeat({})

    def test_unconfigured_key_raises(self):
        with self.assertRaises(control.ControlError):
            control.ControlClient(self.fc.url, "", timeout=1).status()


class LeaseLogic(unittest.TestCase):
    def setUp(self):
        self.now = [100.0]
        self.tmp = Path(tempfile.mkdtemp())
        self.l = lease.Lease(10.0, self.tmp / "lease.json", clock=lambda: self.now[0], boot="b1")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def ans(self, **kw):
        a = {"epoch": 1, "writer": "local", "mode": "normal", "lease_granted": True, "lease_ms": 90000}
        a.update(kw)
        return a

    def test_deadline_uses_t_send_minus_safety(self):
        self.assertEqual(self.l.on_answer(100.0, self.ans()), "grant")
        self.assertAlmostEqual(self.l.deadline, 100 + 90 - 10)
        self.now[0] = 179.9
        self.assertTrue(self.l.valid())
        self.now[0] = 180.0
        self.assertFalse(self.l.valid())
        self.assertFalse(self.l.valid(margin_s=15, now=166))

    def test_failures_do_not_extend_and_denials_close_now(self):
        self.l.on_answer(100.0, self.ans())
        for bad in (self.ans(lease_granted=False, lease_ms=0), self.ans(writer="cloud"), self.ans(mode="failback"),
                    self.ans(mode="failover-readonly", writer="none")):
            self.l.on_answer(100.0, self.ans())
            self.assertEqual(self.l.on_answer(101.0, bad), "deny")
            self.assertFalse(self.l.valid())

    def test_epoch_never_goes_back(self):
        self.l.on_answer(100.0, self.ans(epoch=7))
        self.assertEqual(self.l.on_answer(101.0, self.ans(epoch=6)), "stale-epoch")
        self.assertFalse(self.l.valid())
        self.assertEqual(self.l.on_answer(102.0, self.ans(epoch=7)), "grant")
        self.assertEqual(self.l.on_answer(103.0, self.ans(epoch=9)), "grant")
        self.assertEqual(self.l.epoch, 9)

    def test_persisted_lease_only_for_same_boot(self):
        self.l.on_answer(100.0, self.ans(epoch=3))
        same = lease.Lease(10.0, self.tmp / "lease.json", clock=lambda: 120.0, boot="b1")
        self.assertTrue(same.valid())
        self.assertEqual(same.max_epoch, 3)
        other = lease.Lease(10.0, self.tmp / "lease.json", clock=lambda: 120.0, boot="b2")
        self.assertFalse(other.valid())
        self.assertEqual(other.max_epoch, 3)          # the epoch floor survives reboots


class Budget(unittest.TestCase):
    def test_tail_counted_once_and_month_rollover(self):
        tmp = Path(tempfile.mkdtemp())
        try:
            b = sync_sched.NeonBudget(tmp / "b.json", cu=0.25, cu_hours=100, tail_s=300)
            t = datetime.datetime(2026, 12, 9, tzinfo=datetime.timezone.utc).timestamp()
            b.add_session(t, t + 20, 1000)              # 20 s + 300 s tail
            b.add_session(t + 100, t + 110, 1000)       # inside the tail: only extends to t+410
            self.assertAlmostEqual(b.s["compute_s"], 410)
            b.add_session(t + 3600, t + 3630, 1000)     # separate: 330
            self.assertAlmostEqual(b.s["compute_s"], 740)
            b.add_session(t + 40 * 86400, t + 40 * 86400 + 10, 1)   # January: reset
            self.assertEqual(b.s["month"], "2027-01")
            self.assertAlmostEqual(b.s["compute_s"], 310)
        finally:
            shutil.rmtree(tmp)

    def test_default_interval_projection_is_under_budget_and_backoff_doubles(self):
        tmp = Path(tempfile.mkdtemp())
        try:
            b = sync_sched.NeonBudget(tmp / "b.json", cu=0.25, cu_hours=100, tail_s=300)
            t = datetime.datetime(2026, 12, 1, tzinfo=datetime.timezone.utc).timestamp()
            for i in range(48):                          # one day at 30 min, 15 s sessions
                b.add_session(t + i * 1800, t + i * 1800 + 15, 256 * 1024)
            used, proj = b.fractions(t + 86400, 1800)
            self.assertLess(proj, 0.70)                  # ~32 CU-h/month projected
            self.assertGreater(proj, 0.2)
            self.assertEqual(sync_sched.next_interval(1800, 1800, 21600, 0.75, 0.9), (3600, "backoff"))
            self.assertEqual(sync_sched.next_interval(14400, 1800, 21600, 0.75, 0.9), (21600, "backoff"))
            self.assertEqual(sync_sched.next_interval(21600, 1800, 21600, 0.9, 0.95), (21600, "backoff"))
            self.assertEqual(sync_sched.next_interval(7200, 1800, 21600, 0.1, 0.3), (3600, "recover"))
            self.assertEqual(sync_sched.next_interval(1800, 1800, 21600, 0.1, 0.6), (1800, "steady"))
        finally:
            shutil.rmtree(tmp)


class Slot(unittest.TestCase):
    def kinds(self, **info):
        base = {"wal_status": "reserved", "retained_bytes": 0, "max_slot_wal_keep_bytes": 4 * 2**30}
        base.update(info)
        return [(k, s, key) for k, s, _, key in sync_sched.slot_findings(base)]

    def test_thresholds_and_lost(self):
        self.assertEqual(self.kinds(), [])
        self.assertEqual(self.kinds(retained_bytes=int(2.1 * 2**30)), [("sync-slot-retention", "warning", "50")])
        self.assertEqual(self.kinds(retained_bytes=int(3.3 * 2**30)), [("sync-slot-retention", "error", "80")])
        self.assertIn(("sync-slot-wal", "warning", "extended"), self.kinds(wal_status="extended"))
        self.assertIn(("sync-slot-wal", "error", "unreserved"), self.kinds(wal_status="unreserved"))
        self.assertIn(("standby-stale", "critical", "lost"), self.kinds(wal_status="lost"))
        self.assertEqual(sync_sched.slot_findings(None)[0][0], "sync-slot-missing")


class FakeNotifier:
    def __init__(self):
        self.recs = []

    def notify(self, kind, message, severity="warning", key=None, **d):
        self.recs.append((kind, severity, key))


class SchedulerGating(unittest.TestCase):
    """The sync scheduler never starts a session unless allowed() says normal/local/valid lease; slot 'lost' marks
    the standby stale (no more sessions, standby_schema_ok false); exit 4 notifies at once."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.cfg = config.Config({"BILLIE_PROD_BASE": str(self.tmp), "BILLIE_SYNC_TARGET_URL": "postgresql://x@127.0.0.1:1/x",
                                  "BILLIE_AGENT_PG_DSN": "host=/nonexistent port=1 dbname=x"})
        self.cfg.state.mkdir(parents=True)
        self.n = FakeNotifier()
        self.allowed = [False, "mode=failover-readonly writer=none"]
        self.marker = self.tmp / "ran"
        self.s = sync_sched.SyncScheduler(self.cfg, self.n, lambda *a, **k: None, lambda: tuple(self.allowed),
                                          [sys.executable, "-c", "import sys; open(%r,'a').write('x'); "
                                           "print('{\"ok\": false, \"run_once\": {\"rc\": 4, \"tables\": [\"public.a\"]}}'); "
                                           "sys.exit(4)" % str(self.marker)])
        self.s.next_slot_check = 1e18

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_paused_outside_normal_then_drift_notifies(self):
        for mode in ("failover-readonly", "failover-write", "failback", "no-lease"):
            self.allowed[1] = mode
            self.s.tick(now=1000.0)
            self.assertFalse(self.s.running())
        self.assertFalse(self.marker.exists())
        self.allowed[:] = [True, ""]
        self.s.tick(now=1000.0)
        self.s.proc.wait(10)
        self.s.tick(now=1001.0)
        self.assertTrue(self.marker.exists())
        self.assertIn(("sync-schema-drift", "critical", "drift"), self.n.recs)
        self.assertFalse(self.s.schema_ok())

    def test_schema_ok_needs_matching_release_and_not_stale(self):
        self.s.s.update(last_rc=0, neon_schema_version="20261208160000")
        self.assertFalse(self.s.schema_ok())                       # no release record: never claim ok
        (self.cfg.state / "standby-release.json").write_text(json.dumps({"schema_migrations_version": "20261208160000"}))
        self.assertTrue(self.s.schema_ok())
        self.s.s["standby_stale"] = True
        self.assertFalse(self.s.schema_ok())
        self.allowed[:] = [True, ""]
        self.s.tick(now=5000.0)
        self.assertFalse(self.s.running())                         # stale: no sessions


class Backup(unittest.TestCase):
    def cfg(self):
        return config.Config({"BILLIE_PROD_BASE": "/nonexistent", "BILLIE_BACKUP_HOUR": "3"})

    def test_quiet_hour_postpone_and_force(self):
        c = self.cfg()
        lt = time.localtime()
        day3 = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 3, 0, 0, 0, 0, -1))
        idle = {"load_per_core": 0.1, "memory_pressure": 1}
        busy = {"load_per_core": 2.0, "memory_pressure": 1}
        press = {"load_per_core": 0.1, "memory_pressure": 2}
        today = time.strftime("%Y-%m-%d", time.localtime(day3))
        self.assertEqual(monitor.backup_decision(c, day3 - 60, None, idle)[0], "wait")
        self.assertEqual(monitor.backup_decision(c, day3 + 60, None, idle)[0], "run")
        self.assertEqual(monitor.backup_decision(c, day3 + 60, today, idle)[0], "wait")
        self.assertEqual(monitor.backup_decision(c, day3 + 60, None, busy)[0], "postpone")
        self.assertEqual(monitor.backup_decision(c, day3 + 60, None, press)[0], "postpone")
        self.assertEqual(monitor.backup_decision(c, day3 + 6 * 3600 + 1, None, busy)[0], "force")

    def test_findings(self):
        c = self.cfg()
        s = {"disk_free_gb": 4.0, "memory_pressure": 4, "swap_used_mb": 5000, "logs_mb": 2000,
             "pg": {"ok": True, "connections": 55, "max_connections": 60}}
        kinds = {(k, sev) for k, sev, _, _ in monitor.findings(c, s)}
        self.assertEqual(kinds, {("low-disk", "critical"), ("memory-pressure", "error"), ("swap", "warning"),
                                 ("log-size", "warning"), ("postgres-connections", "warning")})
        self.assertIn(("postgres-down", "critical"), {(k, sev) for k, sev, _, _ in monitor.findings(c, dict(s, pg={"ok": False}))})
        m = monitor.sample(c)
        self.assertIn("disk_free_gb", m)


class Notifications(unittest.TestCase):
    def test_dedup_delivery_and_digest(self):
        tmp = Path(tempfile.mkdtemp())
        try:
            now = [datetime.datetime(2026, 12, 8, 12, tzinfo=datetime.timezone.utc).timestamp()]
            n = notify.Notifier(tmp, osascript="0", clock=lambda: now[0])
            self.assertIsNotNone(n.notify("low-disk", "x", "warning", key="warn"))
            self.assertIsNone(n.notify("low-disk", "x", "warning", key="warn"))      # duplicate suppressed
            self.assertIsNotNone(n.notify("low-disk", "x", "critical", key="warn"))  # escalation is new
            now[0] += 7 * 3600
            self.assertIsNotNone(n.notify("low-disk", "x", "warning", key="warn"))   # window passed
            # a backup.sh record in the same directory is delivered too
            (tmp / "notifications" / "20261208T130000Z-backup-failed.json").write_text(json.dumps(
                {"kind": "backup-failed", "severity": "error", "message": "m", "ts": "20261208T130000Z", "delivered": False}))
            self.assertEqual(n.deliver_pending(), 4)
            self.assertEqual(n.deliver_pending(), 0)
            recs = [json.loads(p.read_text()) for p in (tmp / "notifications").glob("2026*.json")]
            self.assertTrue(all(r["delivered"] and r["channels"] == ["file"] for r in recs))
            d = n.digest(datetime.date(2026, 12, 8))
            data = json.loads(d.read_text())
            self.assertEqual(data["total"], 4)
            self.assertIsNone(n.digest(datetime.date(2026, 12, 8)))                  # once per day
        finally:
            shutil.rmtree(tmp)


class Jobs(unittest.TestCase):
    """Jobs run only with an open gate and enough lease, get the epoch, run once per period, and are terminated
    when the gate closes or the epoch changes."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.cfg = config.Config({"BILLIE_PROD_BASE": str(self.tmp), "BILLIE_AGENT_JOB_LIST": "fx"})
        self.cfg.state.mkdir(parents=True)
        self.gate = [False, 4, 60.0]
        self.out = self.tmp / "out"
        self.sleep = ["0"]
        cmd = lambda name: [sys.executable, "-c", "import os, time; open(%r, 'a').write(os.environ['BILLIE_JOB_EPOCH'] + "
                            "':' + os.environ['BILLIE_JOB_PERIOD'] + '\\n'); time.sleep(float(%r))" % (str(self.out), self.sleep[0])]
        self.r = jobs.JobRunner(self.cfg, FakeNotifier(), lambda *a, **k: None, cmd, lambda: tuple(self.gate))
        self.t = datetime.datetime(2026, 12, 9, 14, 8, tzinfo=datetime.timezone.utc).timestamp()   # after :07

    def tearDown(self):
        if self.r.proc is not None and self.r.proc.poll() is None:
            self.r.proc.kill()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def drain(self, now):
        if self.r.proc is not None:
            self.r.proc.wait(10)
        self.r.tick(now=now)

    def test_gating_epoch_and_idempotency(self):
        self.r.tick(now=self.t)
        self.assertIsNone(self.r.proc)                     # gate closed
        self.gate[:] = [True, 4, 10.0]
        self.r.tick(now=self.t)
        self.assertIsNone(self.r.proc)                     # not enough lease left
        self.gate[:] = [True, 4, 60.0]
        self.r.tick(now=self.t - 120)                      # 14:06, before :07
        self.assertIsNone(self.r.proc)
        self.r.tick(now=self.t)
        self.assertIsNotNone(self.r.proc)
        self.drain(self.t + 1)
        self.r.tick(now=self.t + 2)
        self.assertIsNone(self.r.proc)                     # same hour: done
        self.assertEqual(self.out.read_text().splitlines(), ["4:2026-12-09T14"])
        self.r.tick(now=self.t + 3600)
        self.drain(self.t + 3601)
        self.assertEqual(self.out.read_text().splitlines()[-1], "4:2026-12-09T15")

    def test_terminated_when_gate_closes_or_epoch_changes(self):
        self.sleep[0] = "30"
        self.gate[:] = [True, 4, 60.0]
        self.r.tick(now=self.t)
        p = self.r.proc
        time.sleep(0.5)
        self.gate[0] = False
        self.r.tick(now=self.t + 1)
        self.assertIsNotNone(p.wait(10))
        self.r.tick(now=self.t + 2)
        self.assertNotEqual(self.r.s["fx"].get("done"), "2026-12-09T14")
        # retry later in the same period under a new epoch, then the epoch changes mid-run
        self.gate[:] = [True, 5, 60.0]
        self.r.tick(now=self.t + 700)
        p = self.r.proc
        self.assertIsNotNone(p)
        time.sleep(0.5)
        self.gate[1] = 6
        self.r.tick(now=self.t + 701)
        self.assertIsNotNone(p.wait(10))
        self.assertEqual([l.split(":")[0] for l in self.out.read_text().splitlines()], ["4", "5"])

    def test_period_keys(self):
        self.assertEqual(jobs.period("fx", self.t), ("2026-12-09T14", True))
        self.assertEqual(jobs.period("identity-retention", self.t), ("2026-12-09T14", False))
        self.assertEqual(jobs.period("privacy-retention", self.t), ("2026-12-09", True))


class Cli(unittest.TestCase):
    def test_failover_and_sync_wired(self):
        tmp = tempfile.mkdtemp()
        try:
            env = dict(os.environ, BILLIE_PROD_BASE=tmp)
            cli = [str(T.LP / "bin" / "billie-production")]
            r = subprocess.run(cli + ["failover", "--local"], env=env, capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn('"agent"', r.stdout)
            r = subprocess.run(cli + ["failover"], env=env, capture_output=True, text=True)
            self.assertEqual(r.returncode, 3)
            r = subprocess.run(cli + ["sync", "nonsense"], env=env, capture_output=True, text=True)
            self.assertEqual(r.returncode, 2)
            r = subprocess.run(cli + ["sync", "run-once", "--dry-run"], env=env, capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("dry-run", r.stdout)
        finally:
            shutil.rmtree(tmp)


if __name__ == "__main__":
    unittest.main()
