"""Two-cluster simulation ("local" primary, "neon" standby) driving the real neon_sync.py through injected faults.
FD08_TREE=<orig|patched tree> FD08_TMP=<scratch pg dir> pytest test_sim_sync.py"""
import json, os, subprocess, sys
from pathlib import Path
import psycopg, pytest
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import fdlib as T

DB = "billie_production"


@pytest.fixture(scope="module")
def env():
    local, neon = T.Cluster("sl"), T.Cluster("sn", logical=False)
    T.make_prod(local); T.make_prod(neon, with_slot=False)
    e = dict(os.environ, BILLIE_SYNC_SOURCE_URL=local.url(DB), BILLIE_SYNC_TARGET_URL=neon.url(DB))
    class E: pass
    x = E(); x.local, x.neon, x.env = local, neon, e
    def run(*args, fault=None, extra=None):
        ee = dict(e, FD08_FAULT=fault or "", **(extra or {}))
        p = subprocess.run([sys.executable, str(HERE / "ns_fault.py")] + list(args), env=ee, capture_output=True, text=True, timeout=300)
        lines = [l for l in p.stdout.strip().splitlines() if l.startswith("{")]
        return p.returncode, (json.loads(lines[-1]) if lines else {}), p.stderr
    x.run = run
    x.l = lambda q, *a: local.sql(q, *a, db=DB)
    x.n = lambda q, *a: neon.sql(q, *a, db=DB)
    rc, out, err = run("setup"); assert rc == 0, err
    yield x
    local.stop(); neon.stop()


def rows(x, side, table, order="1"):
    return (x.l if side == "l" else x.n)("SELECT * FROM %s ORDER BY %s" % (table, order))


def assert_converged(x):
    rc, out, err = x.run("verify")
    assert rc == 0 and out["ok"], (out, err)
    for t in ("public.accounts", "public.transactions", "identity.users"):
        assert rows(x, "l", t) == rows(x, "n", t), t


def slot_flush(x):
    return x.l("SELECT confirmed_flush_lsn::text FROM pg_replication_slots WHERE slot_name = 'billie_neon_standby'")[0][0]


def test_1_sigkill_mid_batch_applies_nothing_and_rerun_converges(env):
    x = env
    for g in range(30):
        x.l("BEGIN; INSERT INTO public.transactions(account_id, amount, writer) VALUES (%d, %d, 'k1'); "
            "UPDATE public.accounts SET balance = balance + %d WHERE id = %d; COMMIT" % (1 + g % 20, g, g, 1 + g % 20))
    before = (x.n("SELECT applied_lsn::text, transactions FROM billie_standby.sync_state")[0], slot_flush(x))
    rc, out, _ = x.run("run-once", fault="kill_mid_batch:10")
    assert rc == -9
    assert x.n("SELECT count(*) FROM public.transactions")[0][0] == 0          # whole batch rolled back
    assert (x.n("SELECT applied_lsn::text, transactions FROM billie_standby.sync_state")[0], slot_flush(x)) == before
    rc, out, err = x.run("run-once"); assert rc == 0 and out["transactions"] == 30, (out, err)
    assert_converged(x)


def test_2_sigkill_between_neon_commit_and_slot_advance_never_double_applies(env):
    x = env
    for g in range(20):
        x.l("UPDATE public.accounts SET balance = balance + 1 WHERE id = %d" % (1 + g % 20))
    x.l("DELETE FROM public.transactions WHERE id IN (SELECT id FROM public.transactions ORDER BY id LIMIT 3)")
    flush0 = slot_flush(x)
    rc, out, _ = x.run("run-once", fault="kill_before_advance")
    assert rc == -9 and slot_flush(x) == flush0                               # Neon committed, slot not advanced
    st = x.n("SELECT applied_lsn::text, transactions FROM billie_standby.sync_state")[0]
    assert_converged(x)
    x.l("INSERT INTO public.transactions(account_id, amount, writer) VALUES (1, 1, 'k2')")
    rc, out, err = x.run("run-once"); assert rc == 0, (out, err)
    assert out["skipped"] == 21 and out["transactions"] == 1, out             # replays skipped by LSN
    assert x.n("SELECT transactions FROM billie_standby.sync_state")[0][0] == st[1] + 1
    assert slot_flush(x) != flush0
    assert_converged(x)


def test_3_truncate_large_transaction_and_sequences(env):
    x = env
    x.l("TRUNCATE identity.users")
    x.l("INSERT INTO public.transactions(account_id, amount, writer) SELECT 1 + g % 20, g, 'big' FROM generate_series(1, 20000) g")
    x.l("SELECT nextval('public.accounts_id_seq') FROM generate_series(1, 50)")   # burn values without a commit record
    rc, out, err = x.run("run-once", "--max", "100"); assert rc == 0, (out, err)   # --max never splits a transaction
    assert x.n("SELECT count(*) FROM identity.users")[0][0] == 0
    assert x.n("SELECT count(*) FROM public.transactions WHERE writer = 'big'")[0][0] == 20000
    for seq in ("public.accounts_id_seq", "public.transactions_id_seq"):
        assert x.n("SELECT last_value FROM %s" % seq)[0][0] >= x.l("SELECT last_value FROM %s" % seq)[0][0], seq
    assert_converged(x)


def test_4_promotion_waits_for_the_batch_and_stale_appliers_cannot_touch_cloud_data(env, tmp_path):
    x = env
    x.l("INSERT INTO public.transactions(account_id, amount, writer) VALUES (2, 2, 'pre-promotion')")
    outf = tmp_path / "promo"
    rc, out, err = x.run("run-once", fault="promote_mid_batch", extra={"FD08_OUT": str(outf)}); assert rc == 0, (out, err)
    assert outf.read_text() == "blocked"            # the fence row is held FOR UPDATE for the whole batch
    assert_converged(x)
    seal = out["applied_lsn"]
    # promotion: Cloud takes the fence and writes
    x.n("UPDATE billie_release.write_fence SET epoch = 7, writer = 'cloud'")
    x.n("UPDATE public.accounts SET balance = 999 WHERE id = 1")
    victim = x.n("SELECT max(id) FROM public.transactions")[0][0]
    x.n("DELETE FROM public.transactions WHERE id = %s", victim)
    x.n("INSERT INTO public.transactions(id, account_id, amount, writer) VALUES (900001, 1, 5, 'cloud')")
    snap = (rows(x, "n", "public.accounts"), rows(x, "n", "public.transactions"))
    # a leaked local commit (fence leak) and a stale applier under the old epoch, normal and compensating
    x.l("UPDATE public.accounts SET balance = 5 WHERE id = 1")
    x.l("UPDATE public.transactions SET amount = amount + 1 WHERE id = %s", victim)
    rc, out, _ = x.run("run-once"); assert rc == 6, out
    rc, out, _ = x.run("run-once", "--compensating", "--epoch", "5", "--seal-lsn", seal); assert rc == 6, out
    assert (rows(x, "n", "public.accounts"), rows(x, "n", "public.transactions")) == snap
    # failback started (writer none, epoch 8): a compensating applier that still holds epoch 5 is refused
    x.n("UPDATE billie_release.write_fence SET epoch = 8, writer = 'none'")
    rc, out, _ = x.run("run-once", "--compensating", "--epoch", "5", "--seal-lsn", seal); assert rc == 10, out
    assert (rows(x, "n", "public.accounts"), rows(x, "n", "public.transactions")) == snap
    # put the standby back for the next test (test-only reset: local is the authority again)
    x.n("UPDATE billie_release.write_fence SET epoch = 1, writer = 'local'")
    x.n("DELETE FROM public.transactions WHERE id = 900001")
    x.n("INSERT INTO public.transactions SELECT * FROM (VALUES (%s::bigint, 2::bigint, 0::numeric, 'x'::text, now())) v", victim)
    x.l("UPDATE public.accounts SET balance = balance WHERE id = 1")
    x.l("UPDATE public.transactions SET amount = amount WHERE id = %s", victim)
    rc, out, err = x.run("run-once"); assert rc == 0, (out, err)
    assert_converged(x)


def test_5_schema_drift_stops_and_relation_change_after_a_replayed_transaction(env):
    x = env
    ddl = "CREATE TABLE public.drift (id int PRIMARY KEY, a text, b text, c text)"
    x.l(ddl)
    rc, out, _ = x.run("run-once"); assert rc == 4, out                        # drift: nothing applied
    x.n(ddl)
    x.l("INSERT INTO public.drift VALUES (1, 'a1', 'b1', 'c1'), (2, 'a2', 'b2', 'c2')")   # txn A
    rc, out, _ = x.run("run-once", fault="kill_before_advance"); assert rc == -9   # A is in Neon, slot not advanced
    x.l("UPDATE public.drift SET a = 'a2x' WHERE id = 2")                     # txn B (old row format: id, a, b, c)
    x.l("ALTER TABLE public.drift DROP COLUMN b"); x.n("ALTER TABLE public.drift DROP COLUMN b")   # migration on both sides
    x.l("INSERT INTO public.drift VALUES (3, 'a3', 'c3')")                    # txn C (new row format)
    before = rows(x, "n", "public.drift")
    rc, out, err = x.run("run-once")
    # Either the standby converges, or the applier refuses and changes nothing. It must never report success with a
    # value written into the wrong column.
    if rc == 0:
        assert rows(x, "n", "public.drift") == rows(x, "l", "public.drift"), (rows(x, "n", "public.drift"), rows(x, "l", "public.drift"))
    else:
        assert rows(x, "n", "public.drift") == before
