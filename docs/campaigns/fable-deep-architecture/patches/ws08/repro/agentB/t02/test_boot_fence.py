"""fd08/agentB finding 02: after an unclean stop with the write gate open, PostgreSQL comes back writable for the runtime
roles before (or without) any agent code running. FAILOVER_PROTOCOL.md 7.4 says "the gate is closed by default after boot".

Uses the real agent fence module to open the gate, kills the postmaster with SIGKILL (power-loss stand-in), then starts
PostgreSQL the way launchd does: through bin/run-service postgres. No agent, no watchdog runs after the restart.

LP_DIR=<repo>/ops/local-production (HEAD: fails)    LP_DIR=<patched copy>/ops/local-production (passes)
"""
import os, shutil, signal, socket, subprocess, sys, tempfile, time, types
from pathlib import Path
import psycopg
import pytest

LP = Path(os.environ["LP_DIR"])
sys.path.insert(0, str(LP / "agent"))
from billie_agent import fence  # noqa: E402
PGBIN = Path(os.environ.get("BILLIE_PG_BIN", "/opt/homebrew/opt/postgresql@18/bin"))
HERE = Path(__file__).parent


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0)); return s.getsockname()[1]


class Prod:
    """A scratch base laid out like $BASE (pgdata, run, logs, state), started with the real run-service."""
    def __init__(self):
        self.base = Path(tempfile.mkdtemp(prefix="b", dir=str(HERE)))   # inside the scratch directory
        self.port = free_port()
        self.sock = self.base / "run"
        for d in ("run", "logs", "state"):
            (self.base / d).mkdir()
        subprocess.run([str(PGBIN / "initdb"), "-D", str(self.base / "pgdata"), "-U", "postgres", "--auth=trust", "-E", "UTF8",
                        "--locale=en_US.UTF-8"], check=True, capture_output=True)
        with open(self.base / "pgdata" / "postgresql.conf", "a") as fh:
            fh.write("port=%d\nlisten_addresses='127.0.0.1'\nunix_socket_directories='%s'\n" % (self.port, self.sock))
        self.proc = None
        self.cfg = types.SimpleNamespace(pg_dsn="host=%s port=%d dbname=postgres user=postgres" % (self.sock, self.port),
                                         state=self.base / "state", fence_roles=["billie_rails_runtime"], fence_all_nonsuper=True)

    def start(self):
        env = dict(os.environ, BILLIE_PROD_BASE=str(self.base), BILLIE_PROD_PG_PORT=str(self.port), BILLIE_PG_BIN=str(PGBIN))
        self.proc = subprocess.Popen(["/bin/bash", str(LP / "bin" / "run-service"), "postgres"], env=env,
                                     stdout=subprocess.DEVNULL, stderr=open(self.base / "logs" / "run-service.log", "ab"))
        for _ in range(150):
            if subprocess.run([str(PGBIN / "pg_isready"), "-q", "-h", str(self.sock), "-p", str(self.port)]).returncode == 0:
                return
            time.sleep(0.1)
        raise RuntimeError("postgres did not start: " + (self.base / "logs" / "run-service.log").read_text()[-400:])

    def power_loss(self):
        self.proc.send_signal(signal.SIGKILL)       # run-service exec'ed postgres: this is the postmaster
        self.proc.wait()
        time.sleep(0.5)
        for line in subprocess.run(["pgrep", "-f", str(self.base / "pgdata")], capture_output=True, text=True).stdout.split():
            try: os.kill(int(line), signal.SIGKILL)   # orphaned backends/aux processes of the killed postmaster
            except OSError: pass
        time.sleep(0.5)
        try: (self.base / "pgdata" / "postmaster.pid").unlink()   # a real power loss leaves it; a new boot ignores the stale pid
        except OSError: pass

    def runtime_write(self):
        """What Rails does on a request: a plain session of the runtime role, no options."""
        with psycopg.connect("host=%s port=%d dbname=postgres user=billie_rails_runtime" % (self.sock, self.port), autocommit=True) as c:
            c.execute("INSERT INTO ledger(note) VALUES ('written with no lease')")

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.send_signal(signal.SIGINT); self.proc.wait(timeout=30)
        shutil.rmtree(self.base, ignore_errors=True)


@pytest.fixture
def prod():
    p = Prod()
    try:
        p.start()
        _schema(p)
    except BaseException:
        p.stop()
        raise
    yield p
    p.stop()


def _schema(p):
    with psycopg.connect(p.cfg.pg_dsn, autocommit=True, options="-c default_transaction_read_only=off") as c:   # cluster owner
        c.execute("CREATE ROLE billie_rails_runtime LOGIN")
        c.execute("CREATE TABLE ledger(id bigserial PRIMARY KEY, note text)")
        c.execute("GRANT INSERT, SELECT ON ledger TO billie_rails_runtime; GRANT USAGE ON SEQUENCE ledger_id_seq TO billie_rails_runtime")


def test_gate_is_closed_after_an_unclean_restart_with_the_gate_open(prod):
    fence.close(prod.cfg, "agent start")
    with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
        prod.runtime_write()
    fence.open_gate(prod.cfg, 7, 45.0)              # a granted lease: gate open
    prod.runtime_write()
    prod.power_loss()                               # the lease (monotonic, same boot only) and the watchdog die with the machine
    prod.start()                                    # launchd RunAtLoad; the agent has not run (or cannot start)
    with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
        prod.runtime_write()                        # HEAD: this INSERT commits


def test_gate_can_be_opened_again_after_a_fenced_start(prod):
    """The boot fence must not lock the agent out: a later grant opens the gate with the unchanged open_gate()."""
    fence.open_gate(prod.cfg, 7, 45.0)
    prod.power_loss()
    prod.start()
    fence.open_gate(prod.cfg, 8, 45.0)
    prod.runtime_write()


def test_clean_restart_while_closed_stays_closed(prod):
    fence.close(prod.cfg, "agent start")
    prod.proc.send_signal(signal.SIGINT); prod.proc.wait(timeout=30)
    prod.start()
    with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
        prod.runtime_write()
    assert fence.state(prod.cfg)["read_only"] is True
