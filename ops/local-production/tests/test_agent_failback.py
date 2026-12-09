"""Neon sync scheduling and failback reconciliation against two disposable PostgreSQL 18 clusters ("local" and a
stand-in for "Neon") and the fake coordinator. Synthetic data only. Run with a python that has psycopg 3:

    services/identity-api/.venv/bin/python -m unittest discover -s ops/local-production/tests -p 'test_agent_*.py' -v
"""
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
try:
    import psycopg  # noqa: E402
except ImportError:  # pragma: no cover
    psycopg = None


@unittest.skipUnless(T.HAVE_PG and psycopg is not None, "needs PostgreSQL 18 binaries and psycopg 3")
class SyncAndFailback(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.local = T.Cluster("local")
        cls.neon = T.Cluster("neon", logical=False)
        T.make_prod(cls.local)
        T.make_prod(cls.neon, with_slot=False)
        cls.base = Path(tempfile.mkdtemp(prefix="ba-fb-", dir="/tmp"))
        cls.coord = T.FakeCoordinator(lease_ms=6000)
        cls.saved = dict(os.environ)
        os.environ.update(T.agent_env(cls.local, cls.base, cls.coord.url,
                                      BILLIE_SYNC_TARGET_URL=cls.neon.url("billie_production"),
                                      BILLIE_SYNC_VERIFY_HOUR=0, BILLIE_AGENT_PYTHON=sys.executable))
        from billie_agent import config
        cls.cfg = config.Config()
        r = cls.agent_cli("sync", "setup")
        assert r.returncode == 0, r.stdout + r.stderr

    agents = []

    @classmethod
    def tearDownClass(cls):
        for a in cls.agents:          # stop watchdog children before the clusters go away
            if a.wd is not None:
                a.wd.stop()
        cls.coord.close()
        cls.local.stop()
        cls.neon.stop()
        shutil.rmtree(cls.base, ignore_errors=True)
        os.environ.clear()
        os.environ.update(cls.saved)

    @classmethod
    def agent_cli(cls, *args):
        return subprocess.run([sys.executable, "-I", str(T.AGENT_DIR / "billie-agent")] + list(args),
                              capture_output=True, text=True, timeout=300)

    def make_agent(self):
        from billie_agent import agent
        a = agent.Agent(self.cfg, enable_scheduler=False,
                        health_fn=lambda: {"rails": True, "identity": True, "postgres": True})
        self.agents.append(a)
        return a

    def run_session(self, a):
        a.sync.s["next_due"] = 0
        a.sync.tick()
        self.assertTrue(a.sync.running(), a.sync.s)
        a.sync.proc.wait(120)
        a.sync.tick()
        return a.sync.s

    def test_01_scheduler_applies_and_heartbeat_lsns_converge(self):
        from billie_agent import fence
        a = self.make_agent()
        # not allowed (no lease yet): the scheduler must not start a session
        a.sync.s["next_due"] = 0
        a.sync.tick()
        self.assertFalse(a.sync.running())
        self.assertTrue(a.sync.s["status"].startswith("paused:"), a.sync.s["status"])
        a.heartbeat_once()                           # grant -> gate open
        self.assertTrue(a.gate_open)
        self.local.sql("INSERT INTO public.transactions(account_id, amount, writer) SELECT 1 + g % 20, g, 'local' "
                       "FROM generate_series(1, 300) g", db="billie_production")
        body = a.build_body()
        self.assertNotEqual(body["last_local_commit_lsn"], body["neon_applied_lsn"])
        s = self.run_session(a)
        self.assertEqual(s["last_rc"], 0, s)
        self.assertTrue(s["last_verify"]["ok"], s)
        self.assertGreater(s["budget"]["cu_hours"], 0)
        self.assertEqual(self.neon.sql("SELECT count(*) FROM public.transactions", db="billie_production")[0][0], 300)
        body = a.build_body()
        self.assertEqual(body["last_local_commit_lsn"], body["neon_applied_lsn"])
        self.assertEqual(body["last_local_commit_lsn"], s["applied_lsn"])
        fence.close(self.cfg, "test end")

    def test_02_failback_refuses_to_discard_unapplied_local_commits(self):
        from billie_agent import control, failback, fence, notify, util
        fence.open_gate(self.cfg, 1, 60)
        self.local.sql("INSERT INTO public.transactions(account_id, amount, writer) VALUES (3, 3, 'unsynced')",
                       db="billie_production")
        fence.close(self.cfg, "test")
        self.coord.set(mode="failback", writer="none", epoch=5)
        fb = failback.Failback(self.cfg, control.ControlClient(self.coord.url, T.KEY), util.Log(self.cfg.logs, stderr=False),
                               notify.Notifier(self.cfg.state, osascript="0"), out=lambda *_: None)
        with self.assertRaises(failback.FailbackError) as e:
            fb.run()
        self.assertIn("not in Neon", str(e.exception))
        self.assertFalse((self.cfg.state / "failback.lock").exists())
        self.assertEqual(self.local.sql("SELECT count(*) FROM pg_database WHERE datname LIKE 'billie_production_%'")[0][0], 0)
        # apply it (test-only: in failback the applier is paused by the agent)
        a = self.make_agent()
        a.sync.allowed = lambda: (True, "")
        self.assertEqual(self.run_session(a)["last_rc"], 0)

    def test_03_failback_reconciles_cloud_writes(self):
        from billie_agent import control, failback, fence, notify, util
        nb = "billie_production"
        before_local = self.local.sql("SELECT count(*), sum(amount) FROM public.transactions", db=nb)[0]
        # Cloud (failover-write) wrote to Neon under the write fence
        self.neon.sql("UPDATE billie_release.write_fence SET epoch = 3, writer = 'cloud'", db=nb)
        self.neon.sql("INSERT INTO public.accounts(owner, balance) VALUES ('cloud account', 99)", db=nb)
        self.neon.sql("INSERT INTO public.transactions(account_id, amount, writer) SELECT 21, g, 'cloud' "
                      "FROM generate_series(1, 50) g", db=nb)
        self.neon.sql("UPDATE public.accounts SET balance = balance + 1 WHERE id <= 5", db=nb)
        self.neon.sql("DELETE FROM public.transactions WHERE id IN (SELECT min(id) FROM public.transactions)", db=nb)
        self.neon.sql("INSERT INTO identity.users VALUES ('cloud@example.invalid', 'c')", db=nb)
        self.neon.sql("SELECT setval('public.transactions_id_seq', 5000)", db=nb)
        self.coord.set(mode="failback", writer="none", epoch=5)
        self.coord.reconciles.clear()
        fb = failback.Failback(self.cfg, control.ControlClient(self.coord.url, T.KEY), util.Log(self.cfg.logs, stderr=False),
                               notify.Notifier(self.cfg.state, osascript="0"), out=lambda *_: None)
        # dry-run changes nothing
        res = fb.run(dry_run=True)
        self.assertTrue(res["dry_run"])
        self.assertEqual(self.neon.sql("SELECT epoch, writer FROM billie_release.write_fence", db=nb)[0], (3, "cloud"))
        self.assertEqual(self.local.sql("SELECT count(*) FROM pg_database WHERE datname LIKE 'billie_production_%'")[0][0], 0)
        # the real run
        res = fb.run()
        self.assertTrue(res["ok"], res)
        self.assertEqual(self.neon.sql("SELECT epoch, writer FROM billie_release.write_fence", db=nb)[0], (5, "none"))
        self.assertEqual(len(self.coord.reconciles), 1)
        self.assertEqual(self.coord.reconciles[0]["epoch"], 5)
        self.assertEqual((self.coord.mode, self.coord.writer, self.coord.epoch), ("normal", "local", 6))
        # local now equals Neon, previous database kept intact
        q = "SELECT count(*), sum(amount), (SELECT count(*) FROM public.accounts), (SELECT count(*) FROM identity.users) FROM public.transactions"
        self.assertEqual(self.local.sql(q, db=nb), self.neon.sql(q, db=nb))
        kept = res["kept_database"]
        self.assertFalse(self.local.sql("SELECT datallowconn FROM pg_database WHERE datname = %s", kept)[0][0])
        self.local.sql('ALTER DATABASE "%s" ALLOW_CONNECTIONS true' % kept)      # inspect it (test only)
        self.assertEqual(self.local.sql("SELECT count(*), sum(amount) FROM public.transactions", db=kept)[0], before_local)
        self.assertEqual(self.local.sql("SELECT last_value FROM public.transactions_id_seq", db=nb)[0][0], 5000)
        # the slot belongs to the new database; the old slot is gone
        slots = self.local.sql("SELECT slot_name, database FROM pg_replication_slots")
        self.assertEqual(slots, [("billie_neon_standby", nb)])
        # grants copied: the runtime roles work once the gate opens; new writes reach Neon
        fence.open_gate(self.cfg, 6, 60)
        with psycopg.connect(self.local.dsn(nb, "billie_rails_runtime")) as c:
            c.execute("INSERT INTO public.transactions(account_id, amount, writer) VALUES (21, 7, 'after-failback')")
        with psycopg.connect(self.local.dsn(nb, "billie_identity_runtime")) as c:
            c.execute("INSERT INTO identity.users VALUES ('after@example.invalid', 'a')")
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                c.execute("SELECT balance FROM public.accounts")
        a = self.make_agent()
        a.sync.allowed = lambda: (True, "")
        a.sync.s["last_verify_day"] = None
        s = self.run_session(a)
        self.assertEqual(s["last_rc"], 0, s)
        self.assertTrue(s["last_verify"]["ok"], s)
        self.assertEqual(self.neon.sql("SELECT count(*) FROM public.transactions WHERE writer = 'after-failback'", db=nb)[0][0], 1)
        fence.close(self.cfg, "test end")


if __name__ == "__main__":
    unittest.main()
