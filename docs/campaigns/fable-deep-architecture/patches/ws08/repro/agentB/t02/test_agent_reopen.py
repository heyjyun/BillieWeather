"""fd08/agentB finding 02, agent half: with every postmaster start fenced (run-service), an agent that still holds a
valid lease and believes the gate is open must open it again on the next granted heartbeat. Real Agent, real cluster,
fake coordinator from the repo's agent_testlib (clusters redirected into the scratch directory).
LP_DIR as in test_boot_fence.py. HEAD: fails (stays read-only for as long as the lease keeps being renewed)."""
import os, shutil, sys, tempfile, time
from pathlib import Path
import psycopg, pytest
LP = Path(os.environ["LP_DIR"]); HERE = Path(__file__).parent
sys.path.insert(0, str(LP / "tests")); sys.path.insert(0, str(LP / "agent"))
import agent_testlib as T  # noqa: E402

_real = tempfile.mkdtemp
T.tempfile.mkdtemp = lambda prefix="x", dir=None, **k: _real(prefix="c", dir=str(HERE))   # never /tmp


def write(cluster):
    with psycopg.connect(cluster.dsn("billie_production", "billie_rails_runtime"), autocommit=True) as c:
        c.execute("INSERT INTO public.transactions(account_id, amount, writer) VALUES (1, 1, 'web')")


def test_agent_reopens_the_gate_after_a_fenced_postgres_restart():
    cluster = T.Cluster("r"); T.make_prod(cluster)
    base = Path(_real(prefix="base", dir=str(HERE))); coord = T.FakeCoordinator(lease_ms=8000)
    saved = dict(os.environ); os.environ.update(T.agent_env(cluster, base, coord.url, BILLIE_AGENT_WATCHDOG="0"))
    from billie_agent import agent, config
    a = agent.Agent(config.Config(), enable_scheduler=False, health_fn=lambda: {"rails": True, "identity": True, "postgres": True})
    try:
        a.startup()
        with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
            write(cluster)
        a.heartbeat_once()
        assert a.gate_open is True
        write(cluster)
        # what a fenced restart of PostgreSQL leaves behind while the agent keeps running: the cluster default is 'on'
        cluster.sql("ALTER SYSTEM SET default_transaction_read_only = on"); cluster.sql("SELECT pg_reload_conf()")
        time.sleep(0.3)
        with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
            write(cluster)
        a.heartbeat_once()                           # granted again, same epoch
        assert a.gate_open is True
        write(cluster)                               # HEAD: ReadOnlySqlTransaction, indefinitely
        # and a denied heartbeat still closes
        coord.set(mode="failover-readonly")
        a.heartbeat_once()
        with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
            write(cluster)
    finally:
        try: a.shutdown(seal=False)
        except Exception: pass
        coord.close(); cluster.stop(); shutil.rmtree(base, ignore_errors=True)
        os.environ.clear(); os.environ.update(saved)
