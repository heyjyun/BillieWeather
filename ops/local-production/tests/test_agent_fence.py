"""Safety properties of the Mac agent's write lease and database fence, against a real disposable PostgreSQL 18
cluster and an in-process fake coordinator. Synthetic data only. Run with a python that has psycopg 3:

    services/identity-api/.venv/bin/python -m unittest discover -s ops/local-production/tests -p 'test_agent_*.py' -v
"""
import json
import os
import random
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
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


def commit_end_lsns(cluster):
    # The agent's own heartbeat peeks the same slot; two readers at once get ObjectInUse, so retry (a busy slot is
    # exactly the case where the agent omits its LSNs, see test_03).
    for attempt in range(100):
        try:
            rows = cluster.sql("SELECT data FROM pg_logical_slot_peek_binary_changes('billie_neon_standby', NULL, NULL, "
                               "'proto_version', '1', 'publication_names', 'billie_standby') WHERE get_byte(data, 0) = 67",
                               db="billie_production")
            break
        except psycopg.errors.ObjectInUse:
            if attempt == 99:
                raise
            time.sleep(0.1)
    return [struct.unpack(">Q", bytes(r[0])[10:18])[0] for r in rows]


def lsn_int(s):
    hi, lo = s.split("/")
    return (int(hi, 16) << 32) | int(lo, 16)


class Writer(threading.Thread):
    """Keeps trying to write as a runtime role. Records every commit the server acknowledged."""

    def __init__(self, cluster, role, style, stop):
        super().__init__(daemon=True)
        self.cluster, self.role, self.style, self.stop = cluster, role, style, stop
        self.ok, self.errors, self.ok_after = 0, 0, []
        self.err_kinds = set()

    def run(self):
        conn = None
        while not self.stop.is_set():
            try:
                if conn is None or conn.closed:
                    conn = psycopg.connect(self.cluster.dsn("billie_production", self.role), connect_timeout=3)
                with conn.cursor() as cur:
                    if self.style == "long":            # opens before the fence, commits after
                        cur.execute("INSERT INTO public.transactions(account_id, amount, writer) VALUES (1, 1, %s)", (self.style,))
                        time.sleep(1.5)
                    elif self.style == "idle-tx":
                        cur.execute("SELECT 1")
                        time.sleep(0.7)
                        cur.execute("INSERT INTO public.transactions(account_id, amount, writer) VALUES (2, 1, %s)", (self.style,))
                    else:
                        cur.execute("INSERT INTO public.transactions(account_id, amount, writer) VALUES (%s, 1, %s)",
                                    (random.randint(1, 20), self.style))
                conn.commit()
                self.ok += 1
                self.ok_after.append(time.time())
            except Exception as e:
                self.errors += 1
                self.err_kinds.add(type(e).__name__)
                try:
                    if conn is not None:
                        conn.rollback()
                except Exception:
                    try:
                        conn.close()
                    except Exception:
                        pass
                    conn = None
                time.sleep(0.05)
            if self.style == "fast":
                time.sleep(0.005)
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


@unittest.skipUnless(T.HAVE_PG and psycopg is not None, "needs PostgreSQL 18 binaries and psycopg 3")
class AgentFence(unittest.TestCase):
    def setUp(self):
        self.cluster = T.Cluster("fence")
        T.make_prod(self.cluster)
        self.base = Path(tempfile.mkdtemp(prefix="ba-base-", dir="/tmp"))
        self.coord = T.FakeCoordinator(lease_ms=6000)
        self.saved_env = dict(os.environ)
        os.environ.update(T.agent_env(self.cluster, self.base, self.coord.url))
        from billie_agent import config
        self.cfg = config.Config()
        self.agents = []
        self.stop = threading.Event()
        self.writers = []

    def tearDown(self):
        self.stop.set()
        for w in self.writers:
            w.join(timeout=5)
        for a in self.agents:
            try:
                a.shutdown(seal=False)
            except Exception:
                pass
        self.coord.close()
        self.cluster.stop()
        shutil.rmtree(self.base, ignore_errors=True)
        os.environ.clear()
        os.environ.update(self.saved_env)

    def agent(self, **kw):
        from billie_agent import agent
        a = agent.Agent(self.cfg, enable_scheduler=False, health_fn=lambda: {"rails": True, "identity": True,
                                                                              "postgres": True}, **kw)
        self.agents.append(a)
        return a

    def wait(self, pred, timeout=15, step=0.05):
        end = time.time() + timeout
        while time.time() < end:
            if pred():
                return True
            time.sleep(step)
        return False

    def start_writers(self, styles=("fast", "fast", "tx", "long", "idle-tx"), roles=None):
        roles = roles or ["billie_rails_runtime"] * len(styles)
        for st, role in zip(styles, roles):
            w = Writer(self.cluster, role, st, self.stop)
            w.start()
            self.writers.append(w)

    def read_only_now(self):
        with psycopg.connect(self.cluster.dsn("billie_production", "billie_rails_runtime")) as c:
            return c.execute("SHOW default_transaction_read_only").fetchone()[0] == "on"

    # ------------------------------------------------------------------------------------------------------------
    def test_01_close_terminates_every_pre_fence_writer(self):
        """fence.close: the long transaction opened before the fence cannot commit, nor can a non-application
        role (a human psql session); new transactions are read-only; the fence reports sealed."""
        from billie_agent import fence
        fence.open_gate(self.cfg, 1, 60)
        self.start_writers(("fast", "long", "idle-tx", "fast"),
                           ["billie_rails_runtime", "billie_rails_runtime", "billie_identity_runtime", "psql_human"])
        time.sleep(2.0)
        before = self.cluster.sql("SELECT count(*) FROM public.transactions", db="billie_production")[0][0]
        self.assertGreater(before, 0)
        res = fence.close(self.cfg, "test")
        t_fence = res["closed_at"]
        self.assertTrue(res["sealed"], res)
        self.assertGreaterEqual(res["terminated"], 3)
        time.sleep(2.5)
        late = self.cluster.sql("SELECT count(*) FROM public.transactions WHERE pg_xact_commit_timestamp(xmin) >= %s",
                                t_fence, db="billie_production")[0][0]
        self.assertEqual(late, 0, "a write committed after the fence took effect")
        self.assertTrue(self.read_only_now())
        st = fence.state(self.cfg)
        self.assertTrue(st["sealed"], st)
        # closing again is idempotent and keeps the original fence time (read-only sessions are not dropped again)
        again = fence.close(self.cfg, "again")
        self.assertEqual(again["closed_at"], t_fence)

    def test_02_coordinator_outage_no_commit_after_lease_expiry(self):
        """Core property: during a simulated coordinator outage, no write commits after the lease deadline
        (t_send + lease_ms - safety), which is always before the coordinator's own lease_expires."""
        a = self.agent().start()
        self.assertTrue(self.wait(lambda: a.gate_open is True), "gate never opened")
        self.start_writers()
        time.sleep(2.0)
        self.coord.set(down="hang")              # network blackhole: requests time out
        t_out = time.time()
        last_grant = self.coord.last_grant_at
        coord_expiry = self.coord.lease_expires
        self.assertTrue(self.wait(lambda: a.gate_open is False, timeout=10), "gate did not close")
        t_closed = time.time()
        time.sleep(3.0)
        self.stop.set()
        for w in self.writers:
            w.join(timeout=5)
        last_grant = self.coord.last_grant_at     # a grant may have been in flight when the outage started
        coord_expiry = self.coord.lease_expires
        deadline_bound = last_grant + (6000 - 1000) / 1000.0     # receipt >= t_send, so the agent deadline is <= this
        max_commit = self.cluster.sql(
            "SELECT extract(epoch FROM max(pg_xact_commit_timestamp(xmin)))::float8 FROM public.transactions",
            db="billie_production")[0][0]
        ok = sum(w.ok for w in self.writers)
        self.assertGreater(ok, 20, "writers never committed before the outage")
        self.assertLess(max_commit, deadline_bound, "commit after the agent's lease deadline")
        self.assertLess(max_commit, coord_expiry, "commit after the coordinator's lease_expires")
        self.assertLess(t_closed, coord_expiry, "fence closed after the coordinator's lease_expires")
        self.assertTrue(any(w.errors for w in self.writers))
        self.assertTrue(self.read_only_now())
        print("\n  outage at %.2f, last grant %.2f, gate closed %.2f, last commit %.2f, agent bound %.2f, "
              "coordinator expiry %.2f, commits %d" % (0, last_grant - t_out, t_closed - t_out, max_commit - t_out,
                                                      deadline_bound - t_out, coord_expiry - t_out, ok))

    def test_03_seal_reports_lsn_after_fence_and_reopen_needs_new_lease(self):
        a = self.agent().start()
        self.assertTrue(self.wait(lambda: a.gate_open is True))
        self.start_writers(("fast", "tx"))
        time.sleep(1.5)
        # coordinator moves to failover-readonly: the next answer denies -> immediate close, then a sealed report
        self.coord.set(mode="failover-readonly", writer="none", epoch=2)
        self.assertTrue(self.wait(lambda: a.gate_open is False, timeout=5))
        self.assertTrue(self.wait(lambda: self.coord.sealed is not None, timeout=5), "no sealed report")
        sealed = self.coord.sealed["lsn"]
        ends = commit_end_lsns(self.cluster)
        self.assertEqual(lsn_int(sealed), max(ends), "sealed LSN is not the last decodable commit")
        time.sleep(1.5)
        self.assertEqual(max(commit_end_lsns(self.cluster)), max(ends), "a commit appeared after the seal")
        # From the first sealed heartbeat that carries the sealed LSN onwards, every heartbeat is writable:false and
        # every one that carries an LSN reports that same LSN. A heartbeat can legitimately omit the LSNs while the
        # slot is busy (db.last_local_commit_lsn returns None; the coordinator treats that as "not caught up"), so
        # only heartbeats with an LSN are judged, and at least one must exist.
        def after_seal():
            beats = [b for (_, b, _) in list(self.coord.heartbeats)]
            first = next((i for i, b in enumerate(beats)
                          if b.get("writable") is False and b.get("last_local_commit_lsn") == sealed), None)
            return [] if first is None else beats[first:]
        self.assertTrue(self.wait(lambda: len(after_seal()) >= 2, timeout=10), "no sealed heartbeat carried the LSN")
        beats = after_seal()
        self.assertTrue(all(b["writable"] is False for b in beats), beats)
        with_lsn = [b for b in beats if b.get("last_local_commit_lsn") is not None]
        self.assertGreaterEqual(len(with_lsn), 1)
        self.assertTrue(all(b["last_local_commit_lsn"] == sealed for b in with_lsn), with_lsn)
        # back to normal with a newer epoch: the gate reopens only after a granted answer
        self.coord.set(mode="normal", writer="local", epoch=3)
        self.assertTrue(self.wait(lambda: a.gate_open is True, timeout=5))
        self.assertEqual(a.lease.epoch, 3)
        self.assertFalse(self.read_only_now())
        row = self.cluster.sql("SELECT epoch, gate_open FROM billie_agent.lease", db="billie_production")[0]
        self.assertEqual(tuple(row), (3, True))
        gate = json.loads((self.base / "state" / "write-gate.json").read_text())
        # APP_CHANGES.md section 4 lease-file contract (BILLIE_JOB_LEASE_FILE)
        self.assertEqual((gate["epoch"], gate["writer"], gate["writable"]), (3, "local", True))
        self.assertGreater(gate["lease_expires_at"], time.time())
        self.assertLess(gate["lease_expires_at"], self.coord.lease_expires)
        self.assertEqual(oct((self.base / "state" / "write-gate.json").stat().st_mode & 0o777), "0o644")
        self.coord.set(mode="failover-readonly", writer="none", epoch=4)
        self.assertTrue(self.wait(lambda: a.gate_open is False, timeout=5))
        gate = json.loads((self.base / "state" / "write-gate.json").read_text())
        self.assertEqual((gate["writable"], gate["writer"]), (False, "none"))

    def test_04_stale_epoch_never_opens(self):
        a = self.agent().start()
        self.assertTrue(self.wait(lambda: a.gate_open is True))
        self.coord.set(epoch=5)
        self.assertTrue(self.wait(lambda: a.lease.max_epoch == 5))
        self.coord.set(force_epoch=4)            # an answer from an older epoch (coordinator reset / replay)
        self.assertTrue(self.wait(lambda: a.gate_open is False, timeout=5))
        time.sleep(1.5)
        self.assertFalse(a.gate_open)
        self.assertTrue(self.read_only_now())
        self.coord.set(force_epoch=None)         # epoch 5 again: equal to the accepted maximum -> opens
        self.assertTrue(self.wait(lambda: a.gate_open is True, timeout=5))

    def test_05_watchdog_closes_when_parent_dies(self):
        from billie_agent import fence, util
        fence.open_gate(self.cfg, 1, 60)
        wd = subprocess.Popen([sys.executable, "-I", str(T.AGENT_DIR / "billie-agent"), "watchdog", "--deadline",
                               repr(util.mono() + 60)], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        time.sleep(1.0)
        self.assertFalse(self.read_only_now())
        wd.stdin.close()                         # parent gone (EOF)
        self.assertEqual(wd.wait(timeout=10), 0)
        self.assertTrue(self.read_only_now())
        self.assertTrue(fence.state(self.cfg)["sealed"])

    def test_06_watchdog_closes_for_a_hung_parent(self):
        """The parent stops renewing (hung) but stays alive: the watchdog closes at deadline - lead by itself."""
        from billie_agent import fence, util
        fence.open_gate(self.cfg, 1, 60)
        deadline = util.mono() + 3.0
        wd = subprocess.Popen([sys.executable, "-I", str(T.AGENT_DIR / "billie-agent"), "watchdog", "--deadline",
                               repr(deadline)], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        try:
            self.start_writers(("fast",))
            self.assertTrue(self.wait(self.read_only_now, timeout=6))
            closed_mono = util.mono()
            self.assertLessEqual(closed_mono, deadline + 0.5)
            time.sleep(1.0)
            t = self.cluster.sql("SELECT closed_at FROM billie_agent.lease", db="billie_production")[0][0]
            late = self.cluster.sql("SELECT count(*) FROM public.transactions WHERE pg_xact_commit_timestamp(xmin) >= %s",
                                    t, db="billie_production")[0][0]
            self.assertEqual(late, 0)
        finally:
            wd.stdin.close()
            wd.wait(timeout=10)

    def test_07_restart_honours_persisted_lease_and_planned_stop_seals(self):
        a = self.agent().start()
        self.assertTrue(self.wait(lambda: a.gate_open is True))
        # planned stop: gate closed, renew:false heartbeat with writable:false and an LSN
        self.coord.set(mode="normal")
        a.shutdown()
        self.agents.remove(a)
        self.assertTrue(self.read_only_now())
        last = self.coord.heartbeats[-1][1]
        self.assertEqual((last["renew"], last["writable"]), (False, False))
        self.assertIn("last_local_commit_lsn", last)
        # a new agent process starts closed and reopens with the next granted heartbeat
        b = self.agent().start()
        self.assertTrue(self.wait(lambda: b.gate_open is True, timeout=5))

    def test_08_unreachable_postgres_omits_lsns(self):
        a = self.agent()
        a.cfg.pg_dsn = self.cluster.dsn("billie_production").replace("port=%d" % self.cluster.port, "port=1")
        a.health_fn = lambda: {"rails": True, "identity": True, "postgres": False}
        body = a.build_body()
        self.assertNotIn("last_local_commit_lsn", body)
        self.assertNotIn("neon_applied_lsn", body)
        self.assertFalse(body["health"]["postgres"])


if __name__ == "__main__":
    unittest.main()
