"""End-to-end test of neon_sync.py against two disposable PostgreSQL 18 clusters (source = "local primary",
target = "Neon"). Synthetic data only. Run:
    services/identity-api/.venv/bin/python -m pytest -q ops/local-production/sync/test_neon_sync.py
Needs PostgreSQL 18 server binaries (BILLIE_PG_BIN, default Homebrew postgresql@18)."""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

import psycopg
import pytest

HERE = Path(__file__).resolve().parent
PG_BIN = Path(os.environ.get("BILLIE_PG_BIN", "/opt/homebrew/opt/postgresql@18/bin"))
SCHEMA = """
CREATE SCHEMA identity; CREATE SCHEMA billie_release;
CREATE TABLE accounts (id bigserial PRIMARY KEY, owner text NOT NULL, balance numeric(14,2) NOT NULL DEFAULT 0,
                       meta jsonb, tags text[], blob bytea, note text);
CREATE TABLE transactions (id bigserial PRIMARY KEY, account_id bigint REFERENCES accounts(id) ON DELETE CASCADE,
                           amount numeric(14,2) NOT NULL, at timestamptz NOT NULL DEFAULT now());
CREATE TABLE audit (id bigserial PRIMARY KEY, what text);
CREATE FUNCTION audit_fn() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN INSERT INTO audit(what) VALUES (TG_OP); RETURN NEW; END$$;
CREATE TRIGGER t_audit AFTER INSERT ON transactions FOR EACH ROW EXECUTE FUNCTION audit_fn();
CREATE TABLE identity.users (email text PRIMARY KEY, name text);
CREATE TABLE billie_release.target (id int PRIMARY KEY, marker text);
"""


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Cluster:
    def __init__(self, root, name, logical):
        self.dir = Path(root) / name
        self.port = free_port()
        subprocess.run([PG_BIN / "initdb", "-D", self.dir, "-U", "postgres", "--auth=trust", "-E", "UTF8"],
                       check=True, capture_output=True)
        conf = f"port={self.port}\nlisten_addresses='127.0.0.1'\nunix_socket_directories='{self.dir}'\n"
        if logical:
            conf += "wal_level=logical\nmax_replication_slots=4\nmax_wal_senders=4\n"
        (self.dir / "postgresql.auto.conf").write_text(conf)
        subprocess.run([PG_BIN / "pg_ctl", "-D", self.dir, "-l", self.dir / "log", "-w", "start"], check=True,
                       capture_output=True)
        self.url = f"postgresql://postgres@127.0.0.1:{self.port}/postgres"

    def sql(self, q, *a):
        with psycopg.connect(self.url, autocommit=True) as c:
            cur = c.execute(q, a or None)
            return cur.fetchall() if cur.description else None

    def stop(self):
        subprocess.run([PG_BIN / "pg_ctl", "-D", self.dir, "-m", "fast", "-w", "stop"], capture_output=True)


@pytest.fixture(scope="module")
def env():
    if not (PG_BIN / "initdb").exists():
        pytest.skip("PostgreSQL 18 server binaries not found")
    root = tempfile.mkdtemp(prefix="neon-sync-test-")
    src, tgt = Cluster(root, "src", True), Cluster(root, "tgt", False)
    try:
        for c in (src, tgt):
            c.sql(SCHEMA)
        yield src, tgt
    finally:
        src.stop(); tgt.stop(); shutil.rmtree(root, ignore_errors=True)


def run(src, tgt, *args):
    e = dict(os.environ, BILLIE_SYNC_SOURCE_URL=src.url, BILLIE_SYNC_TARGET_URL=tgt.url)
    p = subprocess.run([sys.executable, HERE / "neon_sync.py", *args], env=e, capture_output=True, text=True)
    out = p.stdout.strip().splitlines()
    return p.returncode, (json.loads(out[-1]) if out else None), p.stderr


def test_full_lifecycle(env):
    src, tgt = env
    # Rows that exist before the slot: copied by the initial snapshot.
    src.sql("INSERT INTO accounts(owner, balance) VALUES ('a', 10), ('b', 20)")
    rc, out, err = run(src, tgt, "setup"); assert rc == 0, err
    # Changes after slot creation, then a snapshot copy that already contains some of them (overlap).
    src.sql("INSERT INTO accounts(owner, balance, meta, tags, blob, note) VALUES "
            "('c', 30.5, '{\"k\": [1, 2]}', ARRAY['x','y,z','q\"t'], '\\xdeadbeef', repeat('long ', 5000))")
    dump = subprocess.run([PG_BIN / "pg_dump", "--data-only", "-d", src.url, "-n", "public", "-n", "identity",
                           "-n", "billie_release", "--disable-triggers"], check=True, capture_output=True, text=True)
    subprocess.run([PG_BIN / "psql", "-q", "-v", "ON_ERROR_STOP=1", "-d", tgt.url], input=dump.stdout, check=True,
                   capture_output=True, text=True)
    # More changes of every kind.
    src.sql("INSERT INTO transactions(account_id, amount) SELECT id, 5 FROM accounts")
    src.sql("UPDATE accounts SET balance = balance + 1 WHERE owner = 'a'")
    src.sql("UPDATE accounts SET balance = 99 WHERE owner = 'c'")          # TOAST column unchanged -> 'u'
    src.sql("INSERT INTO identity.users VALUES ('u@example.invalid', 'U'), ('v@example.invalid', 'V')")
    src.sql("UPDATE identity.users SET email = 'w@example.invalid' WHERE email = 'u@example.invalid'")  # key change
    src.sql("DELETE FROM identity.users WHERE email = 'v@example.invalid'")
    src.sql("INSERT INTO billie_release.target VALUES (1, 'synthetic')")
    src.sql("BEGIN; INSERT INTO accounts(owner) VALUES ('rolled-back'); ROLLBACK")
    rc, out, err = run(src, tgt, "run-once"); assert rc == 0, err
    assert out["ok"] and out["transactions"] >= 8
    rc, out, err = run(src, tgt, "verify"); assert rc == 0, (out, err)
    # Triggers did not double-fire on the target: audit rows came only from replication.
    assert src.sql("SELECT count(*) FROM audit") == tgt.sql("SELECT count(*) FROM audit")
    # Sequences copied: the next id on the target continues after the source.
    assert tgt.sql("SELECT last_value FROM accounts_id_seq") == src.sql("SELECT last_value FROM accounts_id_seq")

    assert tgt.sql("SELECT email FROM identity.users") == [("w@example.invalid",)]
    # Nothing pending: a second pass applies nothing.
    rc, out, _ = run(src, tgt, "run-once"); assert rc == 0 and out["transactions"] == 0

    # Truncate propagates.
    src.sql("TRUNCATE transactions")
    rc, out, err = run(src, tgt, "run-once"); assert rc == 0, err
    assert tgt.sql("SELECT count(*) FROM transactions") == [(0,)]
    rc, out, err = run(src, tgt, "verify"); assert rc == 0, out

    # Status reports lag and the applied LSN.
    rc, out, _ = run(src, tgt, "status"); assert rc == 0 and out["present"] and out["lag_bytes"] >= 0
    assert out["target"]["applied_lsn"] != "0/0"


def test_replay_after_crash_is_idempotent(env):
    src, tgt = env
    src.sql("INSERT INTO accounts(owner, balance) VALUES ('crash', 1)")
    src.sql("UPDATE accounts SET balance = balance + 1 WHERE owner = 'crash'")
    # Crash simulation (target committed, slot not advanced): copy the slot before the run, then replay the same
    # changes through the un-advanced copy.
    src.sql("SELECT pg_copy_logical_replication_slot('billie_neon_standby', 'billie_crash_copy')")
    rc, out, err = run(src, tgt, "run-once"); assert rc == 0 and out["transactions"] == 2, err
    # Re-run against the un-advanced copy: both transactions are seen again and must be skipped.
    e = {"BILLIE_SYNC_SLOT": "billie_crash_copy"}
    os.environ.update(e)
    try:
        rc, out, err = run(src, tgt, "run-once")
    finally:
        os.environ.pop("BILLIE_SYNC_SLOT")
    assert rc == 0 and out["transactions"] == 0 and out["skipped"] == 2, (out, err)
    assert tgt.sql("SELECT balance FROM accounts WHERE owner = 'crash'") == [(2,)]
    src.sql("SELECT pg_drop_replication_slot('billie_crash_copy')")
    rc, out, _ = run(src, tgt, "verify"); assert rc == 0, out


def test_schema_drift_stops_sync(env):
    src, tgt = env
    src.sql("ALTER TABLE accounts ADD COLUMN extra int")
    src.sql("INSERT INTO accounts(owner, extra) VALUES ('drift', 1)")
    rc, out, _ = run(src, tgt, "run-once")
    assert rc == 4 and out["error"] == "schema_drift" and "public.accounts" in out["tables"]
    tgt.sql("ALTER TABLE accounts ADD COLUMN extra int")                 # release applies the migration to both
    rc, out, err = run(src, tgt, "run-once"); assert rc == 0, err
    rc, out, _ = run(src, tgt, "verify"); assert rc == 0, out


def test_verify_detects_divergence(env):
    src, tgt = env
    tgt.sql("UPDATE accounts SET balance = balance + 0.01 WHERE owner = 'a'")
    rc, out, _ = run(src, tgt, "verify")
    assert rc == 5 and out["mismatched"] == ["public.accounts"]
    tgt.sql("UPDATE accounts SET balance = balance - 0.01 WHERE owner = 'a'")


def test_unprivileged_target_role(env):
    """Neon owner roles cannot set session_replication_role; the apply must still work (FKs enforced)."""
    src, tgt = env
    tgt.sql("CREATE ROLE neon_like LOGIN")
    tgt.sql("GRANT ALL ON SCHEMA public, identity, billie_release, billie_standby TO neon_like")
    tgt.sql("GRANT ALL ON ALL TABLES IN SCHEMA public, identity, billie_release, billie_standby TO neon_like")
    tgt.sql("GRANT ALL ON ALL SEQUENCES IN SCHEMA public, identity, billie_release TO neon_like")
    tgt.sql("GRANT CREATE ON DATABASE postgres TO neon_like")
    src.sql("INSERT INTO accounts(owner, balance) VALUES ('p', 7)")
    src.sql("INSERT INTO transactions(account_id, amount) SELECT id, 3 FROM accounts WHERE owner = 'p'")
    src.sql("DELETE FROM accounts WHERE owner = 'p'")                    # cascades to the child on the source
    class T: url = tgt.url.replace("postgres@", "neon_like@")
    rc, out, err = run(src, T, "run-once"); assert rc == 0, err
    rc, out, _ = run(src, tgt, "verify"); assert rc == 0, out


def test_standby_only_fence_table_is_not_schema_drift(env):
    """billie_release.write_fence exists only on the standby (fence.sql); it must not trip the drift gate."""
    src, tgt = env
    tgt.sql((HERE / "fence.sql").read_text().replace("billie_rails_runtime", "postgres"))
    src.sql("INSERT INTO accounts(owner) VALUES ('after-fence')")
    rc, out, err = run(src, tgt, "run-once"); assert rc == 0, (out, err)
    rc, out, _ = run(src, tgt, "verify"); assert rc == 0, out
    assert tgt.sql("SELECT epoch, writer FROM billie_release.write_fence")[0] == (0, "none")



def test_writer_fence_stops_applier_and_is_not_replicated(env):
    src, tgt = env
    for c in (src, tgt):
        c.sql("CREATE TABLE IF NOT EXISTS billie_release.write_fence (id int PRIMARY KEY, epoch bigint, writer text)")
    src.sql("INSERT INTO billie_release.write_fence VALUES (1, 1, 'local') ON CONFLICT (id) DO NOTHING")
    tgt.sql("INSERT INTO billie_release.write_fence VALUES (1, 2, 'cloud') ON CONFLICT (id) DO UPDATE SET writer='cloud', epoch=2")
    src.sql("INSERT INTO accounts(owner, balance) VALUES ('after-failover', 1)")
    before = tgt.sql("SELECT count(*) FROM accounts")
    rc, out, _ = run(src, tgt, "run-once")
    assert rc == 6 and out["error"] == "fenced"
    assert tgt.sql("SELECT count(*) FROM accounts") == before
    # Back to local ownership: the pending change applies, and the local fence row never overwrote Neon's.
    tgt.sql("UPDATE billie_release.write_fence SET writer = 'local', epoch = 3")
    rc, out, err = run(src, tgt, "run-once"); assert rc == 0, err
    assert tgt.sql("SELECT epoch, writer FROM billie_release.write_fence") == [(3, "local")]
    rc, out, _ = run(src, tgt, "verify"); assert rc == 0, out        # fence table excluded from verify


def test_sequences_never_move_backwards(env):
    src, tgt = env
    tgt.sql("SELECT setval('accounts_id_seq', 50000)")                  # standby used ids during a failover
    src.sql("INSERT INTO accounts(owner) VALUES ('seq')")
    rc, out, err = run(src, tgt, "run-once"); assert rc == 0, err
    assert tgt.sql("SELECT last_value FROM accounts_id_seq") == [(50000,)]


def test_status_reports_alerts(env):
    src, tgt = env
    rc, out, _ = run(src, tgt, "status")
    assert rc == 0 and out["alerts"] == [] and out["wal_status"] == "reserved"


def test_concurrent_runs_do_not_regress(env):
    src, tgt = env
    for i in range(30):
        src.sql("UPDATE accounts SET balance = balance + 1 WHERE owner = 'a'")
    e = dict(os.environ, BILLIE_SYNC_SOURCE_URL=src.url, BILLIE_SYNC_TARGET_URL=tgt.url)
    procs = [subprocess.Popen([sys.executable, HERE / "neon_sync.py", "run-once"], env=e,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(4)]
    results = [(p.wait(), p.stdout.read().decode(), p.stderr.read().decode()[-600:]) for p in procs]
    assert all(r[0] == 0 for r in results), results
    rc, out, _ = run(src, tgt, "verify"); assert rc == 0, out
