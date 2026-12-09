"""D2 compensating sync and D3 incident handling on the Mac side, end to end against two disposable PostgreSQL 18
clusters (local Production, "Neon" stand-in) and the real coordinator.mjs behind tests/coordinator_stub.mjs.
Synthetic data only. Run:
    services/identity-api/.venv/bin/python -m unittest discover -s ops/local-production/tests -p 'test_agent_compensating.py' -v
"""
import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent_testlib as T  # noqa: E402

sys.path.insert(0, str(T.AGENT_DIR))
try:
    import psycopg  # noqa: E402
except ImportError:  # pragma: no cover
    psycopg = None

HERE = Path(__file__).resolve().parent
HAVE_NODE = shutil.which("node") is not None


class Stub:
    def __init__(self):
        self.proc = subprocess.Popen(["node", str(HERE / "coordinator_stub.mjs")], stdout=subprocess.PIPE, text=True)
        line = self.proc.stdout.readline().strip()
        assert line.startswith("PORT "), line
        self.base = "http://127.0.0.1:%s" % line.split()[1]
        self.url = self.base + T.PREFIX

    def set(self, **fields):
        req = urllib.request.Request(self.base + "/__test/set", data=json.dumps(fields).encode(), method="POST")
        urllib.request.urlopen(req, timeout=5).read()

    def state(self):
        return json.loads(urllib.request.urlopen(self.base + "/__test/state", timeout=5).read())

    def close(self):
        self.proc.terminate()
        self.proc.wait(timeout=5)


@unittest.skipUnless(T.HAVE_PG and psycopg is not None and HAVE_NODE, "needs PostgreSQL 18, psycopg 3 and node")
class Compensating(unittest.TestCase):
    def setUp(self):
        self.local = T.Cluster("cmp-local")
        self.neon = T.Cluster("cmp-neon", logical=False)
        T.make_prod(self.local)
        T.make_prod(self.neon, with_slot=False)
        self.base = Path(tempfile.mkdtemp(prefix="ba-cmp-", dir="/tmp"))
        self.stub = Stub()
        self.saved_env = dict(os.environ)
        os.environ.update(T.agent_env(self.local, self.base, self.stub.url,
                                      BILLIE_SYNC_TARGET_URL=self.neon.url("billie_production"),
                                      BILLIE_SYNC_SOURCE_URL=self.local.dsn("billie_production")))
        from billie_agent import config
        self.cfg = config.Config()
        self.cfg.state.mkdir(parents=True, exist_ok=True)
        env = dict(os.environ, BILLIE_SYNC_SOURCE_URL=self.local.dsn("billie_production"),
                   BILLIE_SYNC_TARGET_URL=self.neon.url("billie_production"))
        subprocess.run([sys.executable, str(T.LP / "sync" / "neon_sync.py"), "setup"], env=env, check=True, capture_output=True)

    def tearDown(self):
        self.stub.close()
        self.local.stop()
        self.neon.stop()
        shutil.rmtree(self.base, ignore_errors=True)
        os.environ.clear()
        os.environ.update(self.saved_env)

    # ------------------------------------------------------------------------------------------------ helpers
    def coord_file(self, **kw):
        from billie_agent import util
        d = {"epoch": 2, "writer": "none", "mode": "failover-readonly", "at": util.iso()}
        d.update(kw)
        util.write_json(self.cfg.state / "coordinator.json", d)

    def write_rows(self, n, tag="w"):
        with psycopg.connect(self.local.dsn("billie_production", "billie_rails_runtime")) as c:
            for i in range(n):
                c.execute("INSERT INTO public.transactions(account_id, amount, writer) VALUES (1, 1, %s)", ("%s%d" % (tag, i),))
                c.commit()

    def leak_write(self, tag="leak"):
        """A commit after the seal: the fence leaked (an override only the agent's own session type can do)."""
        from billie_agent import db
        with db.connect(self.cfg.pg_dsn) as c:
            c.execute("INSERT INTO public.transactions(account_id, amount, writer) VALUES (1, 1, %s)", (tag,))

    def seal_local(self):
        from billie_agent import fence, sync_sched
        res = fence.close(self.cfg, "test")
        self.assertTrue(res["sealed"], res)
        return sync_sched.local_head(self.cfg)

    def stub_sealed(self, head):
        now = int(time.time() * 1000)
        self.stub.set(epoch=2, mode="failover-readonly", writer="none", sealed={"lsn": head, "at": now - 5000},
                      last_local_commit_lsn=head, neon_applied_lsn=head, standby_schema_ok=True)

    def run_session(self, mode):
        from billie_agent import sync_sched
        os.environ["BILLIE_SYNC_MODE"] = mode
        buf = io.StringIO()
        try:
            with contextlib.redirect_stdout(buf):
                rc = sync_sched.session(self.cfg)
        finally:
            os.environ.pop("BILLIE_SYNC_MODE", None)
        return rc, json.loads(buf.getvalue().strip().splitlines()[-1])

    def count(self, cluster, writer_like):
        return cluster.sql("SELECT count(*) FROM public.transactions WHERE writer LIKE %s", writer_like, db="billie_production")[0][0]

    # ------------------------------------------------------------------------------------------------ tests
    def test_01_catch_up_reaches_the_seal_and_neon_attests_to_the_real_coordinator(self):
        self.write_rows(5)
        head = self.seal_local()
        self.coord_file()
        self.stub_sealed(head)
        self.stub.set(standby_schema_ok=False)          # hold promotion back so the attestation itself can be inspected
        rc, out = self.run_session("compensating")
        self.assertEqual(rc, 0, out)
        self.assertTrue(out["caught_up"], out)
        self.assertEqual(out["run_once"]["transactions"], 5)
        self.assertTrue(out["report"]["sent"], out)
        self.assertEqual(self.count(self.neon, "w%"), 5)
        st = self.stub.state()
        r = st["neon_report"]
        self.assertEqual((r["applied_lsn"], r["applied_mode"], r["applied_epoch"], r["fence_writer"]), (head, "compensating", 2, "local"))
        self.assertIsNone(st["incident"])
        # the real coordinator accepts it as Neon's attestation at the seal
        status = json.loads(urllib.request.urlopen(urllib.request.Request(
            self.stub.url + "status", data=b"{}", method="POST"), timeout=5).read())
        self.assertTrue(status["promotion"]["neonAttested"], status["promotion"])
        self.assertEqual(status["mode"], "failover-readonly")
        # a second session is a clean no-op; with the schema gate open, its report lets the coordinator promote Cloud
        self.stub.set(standby_schema_ok=True)
        rc, out = self.run_session("compensating")
        self.assertEqual((rc, out["run_once"]["transactions"]), (0, 0))
        self.assertEqual(self.stub.state()["mode"], "failover-write")

    def test_02_commit_beyond_the_seal_applies_nothing_opens_an_incident_and_reconcile_clears_it(self):
        from billie_agent import sync_sched, util
        self.write_rows(3)
        head = self.seal_local()
        self.coord_file()
        self.stub_sealed(head)
        util.write_json(self.cfg.state / "agent-status.json", {"sealed_lsn": head})
        self.leak_write()                                               # a commit appears after the seal
        rc, out = self.run_session("compensating")
        self.assertEqual(rc, 11, out)
        self.assertEqual(out["run_once"]["error"], "lsn_beyond_seal")
        self.assertEqual(self.count(self.neon, "w%"), 0, "nothing at all is applied when the seal is violated")
        self.assertEqual(self.count(self.neon, "leak%"), 0)
        st = self.stub.state()
        self.assertEqual(st["incident"]["kind"], "commit_after_seal")
        # a sealed local database with an unexplained commit cannot promote Cloud
        status = json.loads(urllib.request.urlopen(urllib.request.Request(
            self.stub.url + "status", data=b"{}", method="POST"), timeout=5).read())
        self.assertFalse(status["promotion"]["noIncident"])
        # explicit reconcile: catch Neon up to the verified head, compare every table, clear through the coordinator
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = sync_sched.reconcile(self.cfg)
        res = json.loads(buf.getvalue().strip().splitlines()[-1])
        self.assertEqual(rc, 0, res)
        self.assertTrue(res["cleared"], res)
        self.assertEqual(res["verify"]["mismatched"], [])
        st = self.stub.state()
        self.assertIsNone(st["incident"])
        self.assertEqual(self.count(self.neon, "w%"), 3)
        self.assertEqual(self.count(self.neon, "leak%"), 1)
        self.assertEqual(st["sealed"]["lsn"], sync_sched.local_head(self.cfg), "the seal is rebased onto the verified head")
        # nothing left to clear
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(sync_sched.reconcile(self.cfg), 0)
        self.assertFalse(json.loads(buf.getvalue().strip().splitlines()[-1])["cleared"])

    def test_03_reconcile_refuses_when_neon_diverged(self):
        from billie_agent import sync_sched
        self.write_rows(2)
        head = self.seal_local()
        self.coord_file()
        self.stub_sealed(head)
        self.stub.set(incident={"id": 5, "kind": "neon_lsn_beyond_seal", "detail": {}, "at": 1, "epoch": 2, "mode": "failover-readonly",
                                "count": 1, "kinds": ["neon_lsn_beyond_seal"]})
        # Neon has a row the local database does not: a change nobody can attribute
        self.neon.sql("INSERT INTO public.transactions(id, account_id, amount, writer) VALUES (99999, 1, 9, 'foreign')", db="billie_production")
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = sync_sched.reconcile(self.cfg)
        res = json.loads(buf.getvalue().strip().splitlines()[-1])
        self.assertEqual(rc, 5, res)
        self.assertEqual(res["error"], "verify_failed")
        self.assertEqual(self.stub.state()["incident"]["id"], 5, "the incident stays open")

    def test_04_session_fails_closed_when_it_cannot_prove_the_plan(self):
        from billie_agent import util
        self.write_rows(2)
        # no coordinator answer at all
        rc, out = self.run_session("compensating")
        self.assertEqual((rc, out["error"]), (9, "compensating_not_failover_readonly"))
        # normal mode, stale answer, local database not fenced
        self.coord_file(mode="normal", writer="local")
        self.assertEqual(self.run_session("compensating")[1]["error"], "compensating_not_failover_readonly")
        self.coord_file(at=util.iso(time.time() - 600))
        self.assertEqual(self.run_session("compensating")[1]["error"], "compensating_coordinator_answer_stale")
        self.coord_file()
        self.assertEqual(self.run_session("compensating")[1]["error"], "compensating_local_not_sealed")
        self.seal_local()
        (self.cfg.state / "failback.lock").write_text("x")
        self.assertEqual(self.run_session("compensating")[1]["error"], "compensating_failback_running")
        (self.cfg.state / "failback.lock").unlink()
        # every refusal left Neon untouched
        self.assertEqual(self.count(self.neon, "w%"), 0)

    def test_05_cloud_writer_in_neon_stops_the_session_and_is_reported(self):
        self.write_rows(1)
        head = self.seal_local()
        self.coord_file()
        self.stub_sealed(head)
        self.neon.sql("UPDATE billie_release.write_fence SET epoch = 2, writer = 'cloud'", db="billie_production")
        rc, out = self.run_session("compensating")
        self.assertEqual((rc, out["error"]), (6, "neon_fenced_cloud"))
        self.assertEqual(self.count(self.neon, "w%"), 0)
        self.assertEqual(self.stub.state()["incident"]["kind"], "neon_cloud_writer_unexpected",
                         "a Cloud writer the coordinator never granted is split-brain evidence")

    def test_06_epoch_moved_in_the_fence_stops_the_applier(self):
        self.write_rows(1)
        head = self.seal_local()
        self.coord_file(epoch=2)
        self.stub_sealed(head)
        self.neon.sql("UPDATE billie_release.write_fence SET epoch = 7, writer = 'none'", db="billie_production")
        rc, out = self.run_session("compensating")
        self.assertEqual(rc, 10, out)
        self.assertEqual(out["run_once"]["error"], "epoch_moved")
        self.assertEqual(self.count(self.neon, "w%"), 0)
        self.assertEqual(self.stub.state()["incident"]["kind"], "neon_fence_epoch_ahead")


class Notifier:
    def __init__(self):
        self.recs = []

    def notify(self, kind, message, severity="warning", key=None, **d):
        self.recs.append((kind, severity, key))


class SchedulerCompensating(unittest.TestCase):
    """The scheduler starts a compensating session only for a fresh failover-readonly answer, tags it through
    BILLIE_SYNC_MODE, keeps its own cadence, and never lets it disturb the normal interval or verify bookkeeping."""

    def setUp(self):
        from billie_agent import config
        self.tmp = Path(tempfile.mkdtemp())
        self.cfg = config.Config({"BILLIE_PROD_BASE": str(self.tmp), "BILLIE_SYNC_TARGET_URL": "postgresql://x@127.0.0.1:1/x",
                                  "BILLIE_AGENT_PG_DSN": "host=/nonexistent port=1 dbname=x"})
        self.cfg.state.mkdir(parents=True)
        self.n = Notifier()
        self.allowed = [False, "mode=failover-readonly writer=none"]
        self.out = self.tmp / "modes"
        code = ("import os,sys,json; open(%r,'a').write(os.environ.get('BILLIE_SYNC_MODE','?')+'\\n'); "
                "print(json.dumps({'ok': True, 'mode': 'compensating', 'caught_up': %%s, 'run_once': {'rc': 0, 'applied_lsn': '0/10'}})); "
                "sys.exit(%%d)" % str(self.out))
        self.code = code
        self.make(True, 0)

    def make(self, caught_up, rc):
        from billie_agent import sync_sched
        self.s = sync_sched.SyncScheduler(self.cfg, self.n, lambda *a, **k: None, lambda: tuple(self.allowed),
                                          [sys.executable, "-c", self.code % (caught_up, rc)])
        self.s.next_slot_check = 1e18

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def answer(self, **kw):
        from billie_agent import util
        d = {"epoch": 2, "writer": "none", "mode": "failover-readonly", "at": util.iso()}
        d.update(kw)
        util.write_json(self.cfg.state / "coordinator.json", d)

    def run_tick(self, now):
        self.s.tick(now=now)
        if self.s.proc is not None:
            self.s.proc.wait(10)
            self.s.tick(now=now + 0.1)

    def modes(self):
        return self.out.read_text().split() if self.out.exists() else []

    def test_gate_truth_table(self):
        from billie_agent import sync_sched, util
        self.assertFalse(sync_sched.compensating_gate(self.cfg), "no answer")
        self.answer()
        self.assertTrue(sync_sched.compensating_gate(self.cfg))
        for kw in ({"mode": "normal", "writer": "local"}, {"mode": "failover-write", "writer": "cloud"}, {"mode": "failback"},
                   {"writer": "local"}, {"epoch": "2"}, {"at": util.iso(time.time() - 600)}, {"at": "garbage"}, {"at": None}):
            self.answer(**kw)
            self.assertFalse(sync_sched.compensating_gate(self.cfg), kw)
        self.answer()
        (self.cfg.state / "failback.lock").write_text("1")
        self.assertFalse(sync_sched.compensating_gate(self.cfg))

    def test_starts_only_for_failover_readonly_and_tags_the_session(self):
        for kw in ({"mode": "normal", "writer": "local"}, {"mode": "failover-write", "writer": "cloud"}, {"mode": "failback"}):
            self.answer(**kw)
            self.run_tick(1000.0)
            self.assertEqual(self.modes(), [], kw)
        self.answer()
        self.run_tick(1000.0)
        self.assertEqual(self.modes(), ["compensating"])
        self.assertEqual(self.s.s["last_rc"], 0)

    def test_cadence_is_separate_and_normal_interval_is_untouched(self):
        self.answer()
        base_interval = self.s.s["interval_s"]
        self.run_tick(1000.0)
        self.assertEqual(self.s.s["comp_next_due"], 1000.1 + 300.0, "caught up: idle cadence")
        self.assertNotIn("next_due", self.s.s)
        self.assertEqual(self.s.s["interval_s"], base_interval)
        self.run_tick(1200.0)
        self.assertEqual(self.modes(), ["compensating"], "not due yet")
        self.run_tick(1301.0)
        self.assertEqual(self.modes(), ["compensating", "compensating"])
        self.make(False, 0)                                  # not caught up yet: short cadence
        self.run_tick(2000.0)
        self.assertEqual(self.s.s["comp_next_due"], 2000.1 + 20.0)

    def test_refusal_codes_notify_and_back_off(self):
        for rc, kind in ((9, "sync-compensating-blocked"), (10, "sync-epoch-moved"), (11, "sync-beyond-seal")):
            self.n.recs.clear()
            self.make(False, rc)
            self.answer()
            self.s.s.pop("comp_next_due", None)
            self.run_tick(3000.0)
            self.assertIn(kind, [r[0] for r in self.n.recs], rc)
            self.assertEqual(self.s.s["comp_next_due"], 3000.1 + 300.0)


if __name__ == "__main__":
    unittest.main()
