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


# ======================================================================================================
# D2 compensating sync and the epoch/writer CAS (FAILOVER_PROTOCOL.md 2a). Own cluster pair per test module run.
# ======================================================================================================
import argparse
import importlib.util
import struct
import threading


def _load_module():
    spec = importlib.util.spec_from_file_location("neon_sync_under_test", HERE / "neon_sync.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def commit_ends(src):
    rows = src.sql("SELECT data FROM pg_logical_slot_peek_binary_changes('billie_neon_standby', NULL, NULL, "
                   "'proto_version', '1', 'publication_names', 'billie_standby') WHERE get_byte(data, 0) = 67")
    return [struct.unpack(">Q", bytes(r[0])[10:18])[0] for r in rows]


def lsn_text(v):
    return f"{v >> 32:X}/{v & 0xFFFFFFFF:X}"


def slot_flush(src):
    return src.sql("SELECT confirmed_flush_lsn::text FROM pg_replication_slots WHERE slot_name = 'billie_neon_standby'")[0][0]


def fence(tgt, epoch, writer):
    tgt.sql("UPDATE billie_release.write_fence SET epoch = %s, writer = %s", epoch, writer)


@pytest.fixture()
def comp():
    if not (PG_BIN / "initdb").exists():
        pytest.skip("PostgreSQL 18 server binaries not found")
    root = tempfile.mkdtemp(prefix="neon-sync-comp-")
    src, tgt = Cluster(root, "src", True), Cluster(root, "tgt", False)
    try:
        for c in (src, tgt):
            c.sql(SCHEMA)
        rc, _, err = run(src, tgt, "setup"); assert rc == 0, err
        tgt.sql((HERE / "fence.sql").read_text().replace("billie_rails_runtime", "postgres"))
        fence(tgt, 4, "none")
        yield src, tgt
    finally:
        for k in ("BILLIE_SYNC_SOURCE_URL", "BILLIE_SYNC_TARGET_URL"):   # set by _in_thread; never leak into other tests
            os.environ.pop(k, None)
        src.stop(); tgt.stop(); shutil.rmtree(root, ignore_errors=True)


def count(c, owner):
    return c.sql("SELECT count(*) FROM accounts WHERE owner = %s", owner)[0][0]


def comp_args(seal, epoch=4):
    return ["run-once", "--compensating", "--epoch", str(epoch), "--seal-lsn", lsn_text(seal) if isinstance(seal, int) else seal]


def test_compensating_catches_up_to_the_seal_and_records_attribution(comp):
    src, tgt = comp
    for i in range(3):
        src.sql("INSERT INTO accounts(owner, balance) VALUES (%s, 1)", f"c{i}")
    seal = max(commit_ends(src))
    rc, out, err = run(src, tgt, *comp_args(seal)); assert rc == 0, (out, err)
    assert out["transactions"] == 3 and out["mode"] == "compensating" and out["applied_lsn"] == lsn_text(seal)
    assert slot_flush(src) == lsn_text(seal)
    assert tgt.sql("SELECT applied_epoch, applied_mode FROM billie_standby.sync_state") == [(4, "compensating")]
    rc, out, _ = run(src, tgt, "verify"); assert rc == 0 and out["ok"]
    assert out["neon"]["applied_lsn"] == lsn_text(seal) and out["neon"]["fence_writer"] == "none"
    rc, out, _ = run(src, tgt, "facts"); assert rc == 0 and out["neon"]["fence_epoch"] == 4
    # idempotent once caught up
    rc, out, _ = run(src, tgt, *comp_args(seal)); assert rc == 0 and out["transactions"] == 0


def test_compensating_requires_epoch_and_seal(comp):
    src, tgt = comp
    src.sql("INSERT INTO accounts(owner) VALUES ('x')")
    for extra in (["--compensating"], ["--compensating", "--epoch", "4"], ["--compensating", "--seal-lsn", "0/10"]):
        rc, out, _ = run(src, tgt, "run-once", *extra)
        assert rc == 2 and out["error"] == "compensating_requires_epoch_and_seal_lsn"
    assert count(tgt, "x") == 0


def test_commit_beyond_the_seal_applies_nothing(comp):
    """An LSN beyond the seal: the fence leaked. Fail closed: nothing applied, slot not advanced."""
    src, tgt = comp
    src.sql("INSERT INTO accounts(owner) VALUES ('sealed-1')")
    seal = max(commit_ends(src))
    src.sql("INSERT INTO accounts(owner) VALUES ('after-seal')")
    flush = slot_flush(src)
    rc, out, _ = run(src, tgt, *comp_args(seal))
    assert rc == 11 and out["error"] == "lsn_beyond_seal" and out["count"] == 1
    assert count(tgt, "sealed-1") == 0 and count(tgt, "after-seal") == 0
    assert slot_flush(src) == flush


def test_seal_caps_a_normal_run_and_the_slot_stops_at_what_was_applied(comp):
    src, tgt = comp
    src.sql("INSERT INTO accounts(owner) VALUES ('first')")
    seal = max(commit_ends(src))
    src.sql("INSERT INTO accounts(owner) VALUES ('second')")
    rc, out, err = run(src, tgt, "run-once", "--epoch", "4", "--seal-lsn", lsn_text(seal)); assert rc == 0, err
    assert out["transactions"] == 1 and count(tgt, "first") == 1 and count(tgt, "second") == 0
    assert slot_flush(src) == lsn_text(seal)
    rc, out, err = run(src, tgt, "run-once"); assert rc == 0 and count(tgt, "second") == 1


def test_applied_lsn_already_beyond_the_seal_is_refused(comp):
    src, tgt = comp
    src.sql("INSERT INTO accounts(owner) VALUES ('s')")
    seal = max(commit_ends(src))
    tgt.sql("UPDATE billie_standby.sync_state SET applied_lsn = %s::pg_lsn", lsn_text(seal + 4096))
    rc, out, _ = run(src, tgt, *comp_args(seal))
    assert rc == 11 and out["error"] == "applied_beyond_seal"
    assert count(tgt, "s") == 0


def test_cloud_writer_stops_compensating_apply(comp):
    src, tgt = comp
    src.sql("INSERT INTO accounts(owner) VALUES ('late')")
    seal = max(commit_ends(src))
    fence(tgt, 5, "cloud")
    rc, out, _ = run(src, tgt, *comp_args(seal, epoch=5))
    assert rc == 6 and out["error"] == "fenced" and count(tgt, "late") == 0


def test_epoch_ahead_of_the_applier_stops_it_even_without_a_cloud_writer(comp):
    """Failback bumped the fence (writer none) past the epoch the applier holds: stale applier, abort."""
    src, tgt = comp
    src.sql("INSERT INTO accounts(owner) VALUES ('stale')")
    seal = max(commit_ends(src))
    fence(tgt, 9, "none")
    rc, out, _ = run(src, tgt, *comp_args(seal, epoch=4))
    assert rc == 10 and out["error"] == "epoch_moved" and out["fence_epoch"] == 9
    assert count(tgt, "stale") == 0


def test_unknown_fence_state_fails_closed_when_compensating(comp):
    src, tgt = comp
    src.sql("INSERT INTO accounts(owner) VALUES ('f')")
    seal = max(commit_ends(src))
    tgt.sql("DELETE FROM billie_release.write_fence")
    rc, out, _ = run(src, tgt, *comp_args(seal)); assert rc == 9 and out["error"] == "fence_row_missing"
    tgt.sql("DROP TABLE billie_release.write_fence")
    rc, out, _ = run(src, tgt, *comp_args(seal)); assert rc == 9 and out["error"] == "fence_missing"
    assert count(tgt, "f") == 0
    # the legacy (non-compensating) path keeps working before the fence exists
    rc, out, err = run(src, tgt, "run-once"); assert rc == 0, err


def test_unreadable_fence_row_fails_closed(comp):
    """The applier cannot lock the fence row (a promotion holds it): lock timeout becomes exit 9, nothing applied."""
    src, tgt = comp
    src.sql("INSERT INTO accounts(owner) VALUES ('locked')")
    seal = max(commit_ends(src))
    holder = psycopg.connect(tgt.url)
    holder.execute("SELECT 1 FROM billie_release.write_fence FOR UPDATE")
    os.environ["BILLIE_SYNC_FENCE_LOCK_TIMEOUT"] = "400ms"
    try:
        rc, out, _ = run(src, tgt, *comp_args(seal))
    finally:
        os.environ.pop("BILLIE_SYNC_FENCE_LOCK_TIMEOUT")
        holder.rollback(); holder.close()
    assert rc == 9 and out["error"] == "fence_unavailable" and count(tgt, "locked") == 0


def _in_thread(mod, src, tgt, **kw):
    os.environ.update(BILLIE_SYNC_SOURCE_URL=src.url, BILLIE_SYNC_TARGET_URL=tgt.url)
    box = {}

    def go():
        try:
            box["rc"] = mod.cmd_run_once(argparse.Namespace(max=1000, **kw))
        except Exception as e:      # noqa: BLE001
            box["exc"] = e
    t = threading.Thread(target=go, daemon=True)
    return t, box


def test_batch_failure_mid_way_rolls_back_everything(comp):
    src, tgt = comp
    for i in range(4):
        src.sql("INSERT INTO accounts(owner) VALUES (%s)", f"m{i}")
    seal = max(commit_ends(src))
    mod = _load_module()
    flush = slot_flush(src)

    def boom(idx, end):
        if idx == 2:
            raise RuntimeError("simulated abort mid-batch")
    mod._batch_hook = boom
    t, box = _in_thread(mod, src, tgt, compensating=True, epoch=4, seal_lsn=lsn_text(seal))
    t.start(); t.join(30)
    assert isinstance(box.get("exc"), RuntimeError)
    assert tgt.sql("SELECT count(*) FROM accounts WHERE owner LIKE 'm%'") == [(0,)]
    assert tgt.sql("SELECT applied_lsn::text FROM billie_standby.sync_state") == [("0/0",)]
    assert slot_flush(src) == flush
    mod._batch_hook = None
    t, box = _in_thread(mod, src, tgt, compensating=True, epoch=4, seal_lsn=lsn_text(seal))
    t.start(); t.join(30)
    assert box.get("rc") == 0
    assert tgt.sql("SELECT count(*) FROM accounts WHERE owner LIKE 'm%'") == [(4,)]


def test_promotion_race_in_flight_batch_blocks_promotion_then_later_applier_is_fenced(comp):
    """Applier holds the fence row FOR UPDATE for the whole batch, so a promotion cannot slip in mid-batch: the
    promoting write waits (here it times out), the batch commits whole, and only then does the promotion win.
    Every later applier run is refused (exit 6) and applies nothing."""
    src, tgt = comp
    for i in range(3):
        src.sql("INSERT INTO accounts(owner) VALUES (%s)", f"r{i}")
    seal = max(commit_ends(src))
    mod = _load_module()
    in_batch, release = threading.Event(), threading.Event()

    def pause(idx, end):
        if idx == 1:
            in_batch.set()
            assert release.wait(30)
    mod._batch_hook = pause
    t, box = _in_thread(mod, src, tgt, compensating=True, epoch=4, seal_lsn=lsn_text(seal))
    t.start()
    assert in_batch.wait(30)
    with psycopg.connect(tgt.url, autocommit=True, options="-c lock_timeout=400ms") as c:
        with pytest.raises(psycopg.errors.LockNotAvailable):
            c.execute("UPDATE billie_release.write_fence SET epoch = 5, writer = 'cloud'")
    assert tgt.sql("SELECT epoch, writer FROM billie_release.write_fence") == [(4, "none")]
    release.set(); t.join(30)
    mod._batch_hook = None
    assert box.get("rc") == 0
    fence(tgt, 5, "cloud")                                  # promotion proceeds after the batch committed
    src.sql("INSERT INTO accounts(owner) VALUES ('post-promotion')")
    rc, out, _ = run(src, tgt, "run-once", "--compensating", "--epoch", "4", "--seal-lsn", "FFFFFFFF/0")
    assert rc == 6 and count(tgt, "post-promotion") == 0
    assert tgt.sql("SELECT count(*) FROM accounts WHERE owner LIKE 'r%'") == [(3,)]


def test_verify_without_sync_state_on_target_creates_nothing(env):
    """A scratch-to-scratch self-compare has no billie_standby.sync_state: verify must pass and create no table."""
    src, tgt = env
    rc, out, err = run(src, src, "verify"); assert rc == 0, (out, err)
    assert out["neon"]["applied_lsn"] is None
    assert src.sql("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'billie_standby'")[0][0] == 0
