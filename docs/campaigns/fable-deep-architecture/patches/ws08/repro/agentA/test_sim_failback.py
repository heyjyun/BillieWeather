"""Failback (Neon -> local) and write-gate fault simulations on two disposable clusters, real failback.py / agent.py.
FD08_TREE=<orig|patched tree> FD08_TMP=<scratch pg dir> pytest test_sim_failback.py"""
import json, os, shutil, subprocess, sys, tempfile, time
from pathlib import Path
import psycopg, pytest
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import fdlib as T
sys.path.insert(0, str(T.AGENT_DIR))
DB = "billie_production"
TABLES = ("public.accounts", "public.transactions", "identity.users")


class World:
    def __init__(self):
        self.local, self.neon = T.Cluster("fl"), T.Cluster("fn", logical=False)
        T.make_prod(self.local); T.make_prod(self.neon, with_slot=False)
        self.base = Path(tempfile.mkdtemp(prefix="fb-", dir=os.environ["FD08_TMP"]))
        self.coord = T.FakeCoordinator(lease_ms=6000)
        self.saved = dict(os.environ)
        os.environ.update(T.agent_env(self.local, self.base, self.coord.url, BILLIE_SYNC_TARGET_URL=self.neon.url(DB),
                                      BILLIE_AGENT_PYTHON=sys.executable))
        self.senv = dict(os.environ, BILLIE_SYNC_SOURCE_URL=self.local.url(DB), BILLIE_SYNC_TARGET_URL=self.neon.url(DB),
                         PGOPTIONS="-c default_transaction_read_only=off")
        from billie_agent import config
        self.cfg = config.Config()
        self.agents = []
        rc, out = self.sync("setup"); assert rc == 0, out

    def l(self, q, *a, db=DB): return self.local.sql(q, *a, db=db)
    def n(self, q, *a): return self.neon.sql(q, *a, db=DB)

    def sync(self, *args):
        p = subprocess.run([sys.executable, str(HERE / "ns_fault.py")] + list(args), env=dict(self.senv, FD08_FAULT=""),
                           capture_output=True, text=True, timeout=300)
        return p.returncode, p.stdout + p.stderr

    def failback(self, fault=""):
        p = subprocess.run([sys.executable, str(HERE / "fb_fault.py")], env=dict(os.environ, FD08_FAULT=fault),
                           capture_output=True, text=True, timeout=600)
        lines = [x for x in p.stdout.strip().splitlines() if x.startswith("{")]
        return p.returncode, (json.loads(lines[-1]) if lines else {}), p.stderr[-800:]

    def agent(self):
        from billie_agent import agent
        a = agent.Agent(self.cfg, enable_scheduler=False, health_fn=lambda: {"rails": True, "identity": True, "postgres": True})
        self.agents.append(a)
        return a

    def cloud_writes(self, epoch, tag):
        """Cloud Run in failover-write: takes the Neon fence and writes, updates and deletes."""
        self.n("UPDATE billie_release.write_fence SET epoch = %s, writer = 'cloud'", epoch)
        self.n("INSERT INTO public.accounts(owner, balance) VALUES (%s, 99)", "cloud " + tag)
        self.n("INSERT INTO public.transactions(account_id, amount, writer) SELECT 1, g, %s FROM generate_series(1, 40) g", tag)
        self.n("UPDATE public.accounts SET balance = balance + 7 WHERE id <= 5")
        self.n("DELETE FROM identity.users WHERE email = (SELECT min(email) FROM identity.users)")
        self.n("DELETE FROM public.transactions WHERE id = (SELECT min(id) FROM public.transactions)")

    def assert_converged(self):
        for t in TABLES:
            assert self.l("SELECT * FROM %s ORDER BY 1" % t) == self.n("SELECT * FROM %s ORDER BY 1" % t), t
        q = "SELECT sequencename, last_value FROM pg_sequences WHERE schemaname IN ('public','identity') ORDER BY 1"
        assert self.l(q) == self.n(q)

    def close(self):
        for a in self.agents:
            try:
                a.shutdown(seal=False)
            except Exception:
                pass
        self.coord.close(); self.local.stop(); self.neon.stop()
        shutil.rmtree(self.base, ignore_errors=True)
        os.environ.clear(); os.environ.update(self.saved)


@pytest.fixture()
def w():
    x = World()
    try:
        yield x
    finally:
        x.close()


def prepare_failover(w):
    """Local wrote and synced, then sealed; Cloud wrote during failover-write; the coordinator is in failback (epoch 5)."""
    from billie_agent import fence
    fence.open_gate(w.cfg, 1, 60)
    w.l("INSERT INTO public.transactions(account_id, amount, writer) SELECT 1 + g % 20, g, 'local' FROM generate_series(1, 60) g")
    rc, out = w.sync("run-once"); assert rc == 0, out
    fence.close(w.cfg, "sealed for failover")
    w.cloud_writes(3, "c1")
    w.coord.set(mode="failback", writer="none", epoch=5)


def test_F1_failback_killed_mid_run_can_be_run_again(w):
    prepare_failover(w)
    rc, out, err = w.failback("kill_in_verify")
    assert rc == -9
    assert (w.cfg.state / "failback.lock").exists()            # SIGKILL leaves the lock behind
    rc, out, err = w.failback()
    assert rc == 0 and out.get("ok"), (rc, out, err)
    assert not (w.cfg.state / "failback.lock").exists()
    w.assert_converged()
    assert (w.coord.mode, w.coord.epoch) == ("normal", 6)


def test_F2_failback_killed_after_the_swap_can_be_run_again_and_heartbeats_stay_healthy(w):
    prepare_failover(w)
    rc, out, err = w.failback("kill_after_swap")
    assert rc == -9
    (w.cfg.state / "failback.lock").unlink()                   # the operator removed the stale lock (F1 is separate)
    assert w.local.sql("SELECT database FROM pg_replication_slots")[0][0] != DB    # slot still on the renamed database
    body = w.agent().build_body()
    assert body["health"]["postgres"] is True, body            # a healthy Mac must not look down (5 min -> failback aborted)
    rc, out, err = w.failback()
    assert rc == 0 and out.get("ok"), (rc, out, err)
    w.assert_converged()
    assert w.local.sql("SELECT slot_name, database FROM pg_replication_slots") == [("billie_neon_standby", DB)]


def test_F3_aborted_failback_then_repromotion_then_second_failback_converges_without_resurrecting_rows(w):
    from billie_agent import fence
    prepare_failover(w)
    gone_before = w.l("SELECT min(id) FROM public.transactions")[0][0]     # Cloud deleted this row (c1)
    rc, out, err = w.failback("kill_in_verify"); assert rc == -9
    (w.cfg.state / "failback.lock").unlink(missing_ok=True)
    assert w.n("SELECT epoch, writer FROM billie_release.write_fence")[0] == (5, "none")
    # failback aborted (Mac was down 5 min): failover-write again at epoch 6; Cloud writes more; then failback at 7
    w.cloud_writes(6, "c2")
    gone2 = w.l("SELECT min(email) FROM identity.users")[0][0]
    w.coord.set(mode="failback", writer="none", epoch=7)
    # a reconciled call for the aborted epoch is refused
    from billie_agent import control
    with pytest.raises(control.ControlError):
        control.ControlClient(w.coord.url, T.KEY).reconciled({"epoch": 5, "status": "complete"})
    rc, out, err = w.failback()
    assert rc == 0 and out.get("ok"), (rc, out, err)
    assert w.n("SELECT epoch, writer FROM billie_release.write_fence")[0] == (7, "none")
    w.assert_converged()
    assert w.l("SELECT count(*) FROM public.transactions WHERE id = %s", gone_before)[0][0] == 0     # not resurrected
    assert w.l("SELECT count(*) FROM identity.users WHERE email = %s", gone2)[0][0] == 0
    assert w.l("SELECT count(*) FROM public.transactions WHERE writer IN ('c1', 'c2')")[0][0] == 80
    # the new slot starts after the copy: nothing is re-sent, and new local writes reach Neon
    assert w.n("SELECT applied_lsn::text FROM billie_standby.sync_state")[0][0] == \
        w.l("SELECT confirmed_flush_lsn::text FROM pg_replication_slots WHERE slot_name = 'billie_neon_standby'")[0][0]
    fence.open_gate(w.cfg, 8, 60)
    w.l("INSERT INTO public.transactions(account_id, amount, writer) VALUES (1, 1, 'after')")
    rc, out = w.sync("run-once"); assert rc == 0, out
    assert '"transactions": 1' in out, out
    w.assert_converged()


def writable(w):
    try:
        with psycopg.connect(w.local.dsn(DB, "billie_rails_runtime"), autocommit=True) as c:
            c.execute("INSERT INTO public.transactions(account_id, amount, writer) VALUES (1, 1, 'probe')")
        return True
    except psycopg.errors.ReadOnlySqlTransaction:
        return False


def test_G1_gate_closed_behind_the_agents_back_is_reopened_on_the_next_granted_lease(w):
    from billie_agent import fence
    a = w.agent()
    a.startup()
    a.heartbeat_once()
    assert a.gate_open is True and writable(w)
    fence.close(w.cfg, "manual (billie-agent fence close)")     # same call as the CLI, or a watchdog racing a renewal
    assert not writable(w)
    for _ in range(3):                                          # the coordinator keeps granting the lease
        time.sleep(0.6)
        ans = a.heartbeat_once()
        assert ans["lease_granted"] is True
    st = json.loads((w.cfg.state / "write-gate.json").read_text())
    assert writable(w), "lease held, agent reports gate_open=%s, gate file open=%s, but the database is read-only" % (a.gate_open, st.get("open"))


def test_G2_cluster_restarted_by_the_service_runner_is_read_only_until_a_lease_is_granted(w):
    a = w.agent()
    a.startup()
    a.heartbeat_once()
    assert a.gate_open is True and writable(w)
    # power loss / crash of PostgreSQL while the gate is open, then launchd starts it again through bin/run-service
    pgctl = str(T.PG_BIN / "pg_ctl")
    subprocess.run([pgctl, "-D", str(w.local.dir), "-m", "immediate", "-w", "stop"], check=True, capture_output=True)
    (w.base / "pgdata").symlink_to(w.local.dir)
    env = dict(os.environ, BILLIE_PROD_BASE=str(w.base), BILLIE_PG_BIN=str(T.PG_BIN))
    svc = subprocess.Popen(["/bin/bash", str(T.LP / "bin" / "run-service"), "postgres"], env=env, stdout=subprocess.DEVNULL,
                           stderr=subprocess.PIPE, text=True)
    try:
        for _ in range(100):
            if subprocess.run([str(T.PG_BIN / "pg_isready"), "-q", "-h", str(w.local.sock), "-p", str(w.local.port)]).returncode == 0:
                break
            assert svc.poll() is None, svc.stderr.read()
            time.sleep(0.2)
        # no agent has acted yet (it may be slow, crashed or misconfigured): the lease-less database must not take writes
        was_writable = writable(w)
        # the running agent then recovers by itself: next granted lease reopens the gate
        ok = False
        for _ in range(6):
            time.sleep(0.6)
            a.heartbeat_once()
            if writable(w):
                ok = True
                break
        assert not was_writable, "PostgreSQL came back writable after a crash with no lease holder"
        assert ok, "agent never reopened the gate after the restart"
    finally:
        svc.terminate()
        try:
            svc.wait(20)
        except subprocess.TimeoutExpired:
            svc.kill()


def test_G3_large_slot_backlog_does_not_make_the_heartbeat_report_postgres_down(w):
    """The standby applier is behind (Neon unreachable, budget back-off, a bulk backfill): 2,000,000 pending row changes (well past the 10 s peek limit)."""
    from billie_agent import fence
    a = w.agent()
    a.startup()
    a.heartbeat_once()
    assert a.gate_open is True
    w.l("INSERT INTO public.transactions(account_id, amount, writer) SELECT 1 + g % 20, g, 'bulk' FROM generate_series(1, 2000000) g")
    t = time.time()
    body = a.build_body()
    took = time.time() - t
    assert body["health"]["postgres"] is True, "healthy PostgreSQL reported as down after %.1f s (slot peek timed out): %s" % (took, body["health"])
    assert "last_local_commit_lsn" not in body          # position unknown: the coordinator must not promote on it
    t = time.time()
    body = a.build_body()                               # and the next heartbeats do not hammer the slot again
    assert time.time() - t < 3 and body["health"]["postgres"] is True
