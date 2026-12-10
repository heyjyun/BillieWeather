"""WS08 two-cluster fault-injection simulation (synthetic data, disposable clusters in the scratch directory).

L = "local" primary: the REAL Mac-agent fence code (ops/local-production/agent/billie_agent/fence.py) closes and opens it.
N = "neon" standby: the REAL ops/local-production/sync/fence.sql; cloud writers speak the fence protocol of
    lib/billie_write_fence.rb (SELECT ... FOR SHARE, claim, compare) or deliberately skip it (application bypass).
Each scenario prints PASS/FAIL against the invariant it probes; "BOUNDARY" marks behaviour the database does NOT
enforce (recorded as application- or procedure-enforced in WS08.md).
Run: uv run --python 3.13 --with 'psycopg[binary]' python two_cluster_sim.py
"""
import os, shutil, socket, subprocess, sys, threading, time, types
from pathlib import Path
import psycopg

REPO = Path(__file__).resolve().parents[6]
sys.path.insert(0, str(REPO / "ops/local-production/agent"))
from billie_agent import fence  # noqa: E402  (read-only use of the migration lead's code)

SRC = Path(__file__).resolve().parent
HERE = Path(os.environ.get("FD08_SIM_DIR") or __import__("tempfile").mkdtemp(prefix="fd08sim-", dir="/tmp"))
PG = Path(subprocess.run(["pg_config", "--bindir"], capture_output=True, text=True).stdout.strip())
RESULTS = []


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Cluster:
    def __init__(self, name):
        self.root = HERE / name
        shutil.rmtree(self.root, ignore_errors=True)
        self.root.mkdir()
        self.dir, self.port = self.root / "d", free_port()
        subprocess.run([PG / "initdb", "-D", self.dir, "-U", "postgres", "--auth=trust", "-E", "UTF8"], check=True, capture_output=True)
        with open(self.dir / "postgresql.conf", "a") as fh:
            fh.write("port=%d\nlisten_addresses=''\nunix_socket_directories='%s'\nmax_connections=80\nwal_level=logical\n"
                     "max_prepared_transactions=4\nfsync=on\n" % (self.port, self.root))
        self.start()

    def start(self):
        subprocess.run([PG / "pg_ctl", "-D", self.dir, "-l", self.root / "log", "-w", "start"], check=True, capture_output=True)

    def stop(self, mode="fast"):
        subprocess.run([PG / "pg_ctl", "-D", self.dir, "-m", mode, "-w", "stop"], capture_output=True)

    def destroy(self):
        self.stop("immediate")
        shutil.rmtree(self.root, ignore_errors=True)

    def dsn(self, user="postgres", db="app"):
        return "host=%s port=%d dbname=%s user=%s" % (self.root, self.port, db, user)

    def admin(self, q, *a, db="app"):
        with psycopg.connect(self.dsn(db=db), autocommit=True, options="-c default_transaction_read_only=off") as c:
            cur = c.execute(q, a or None)
            return cur.fetchall() if cur.description else None

    def app(self, **kw):
        """A session of the runtime role with NO override: what honest application code gets."""
        return psycopg.connect(self.dsn(user="billie_rails_runtime"), **kw)


def record(name, ok, detail="", boundary=False):
    tag = "BOUNDARY" if boundary else ("PASS" if ok else "FAIL")
    RESULTS.append((name, tag))
    print("%-8s %s%s" % (tag, name, (" :: " + detail) if detail else ""), flush=True)


def raises(fn, *kinds):
    try:
        fn()
        return None
    except kinds or (psycopg.Error,) as e:
        return e


def setup(L, N):
    for c in (L, N):
        with psycopg.connect(c.dsn(db="postgres"), autocommit=True) as a:
            a.execute("CREATE ROLE billie_rails_runtime LOGIN")
            a.execute("CREATE DATABASE app")
        c.admin("CREATE TABLE ledger (id bigserial PRIMARY KEY, tag text NOT NULL, epoch bigint)")
        c.admin("GRANT SELECT, INSERT, UPDATE, DELETE ON ledger TO billie_rails_runtime")
        c.admin("GRANT USAGE ON SEQUENCE ledger_id_seq TO billie_rails_runtime")
    N.admin((REPO / "ops/local-production/sync/fence.sql").read_text())


def cfg_for(L):
    state = L.root / "state"
    state.mkdir(exist_ok=True)
    return types.SimpleNamespace(pg_dsn=L.dsn(), state=state, fence_roles=["billie_rails_runtime"], fence_all_nonsuper=True)


def tags(c):
    return [r[0] for r in c.admin("SELECT tag FROM ledger ORDER BY id")]


# ---------------------------------------------------------------- local primary: the agent's database fence
def local_scenarios(L):
    cfg = cfg_for(L)
    fence.open_gate(cfg, 1, 60)

    # L1 ownership flips mid-transaction
    s = L.app()
    s.execute("INSERT INTO ledger (tag, epoch) VALUES ('L1-open-tx', 1)")
    res = fence.close(cfg, "sim: lease lost")
    err = raises(s.commit)
    record("L1 a transaction open when the fence closes cannot commit", err is not None and "L1-open-tx" not in tags(L) and res["sealed"],
           "terminated=%s sealed=%s commit->%s" % (res["terminated"], res["sealed"], type(err).__name__))

    # L2 a writer that reconnects after the flip (no override) is read-only: transaction and autocommit
    s2 = L.app(autocommit=True)
    e1 = raises(lambda: s2.execute("INSERT INTO ledger (tag) VALUES ('L2-autocommit')"))
    s3 = L.app()
    e2 = raises(lambda: s3.execute("INSERT INTO ledger (tag) VALUES ('L2-tx')"))
    record("L2 a writer reconnecting after the flip is read-only (autocommit and transaction)",
           isinstance(e1, psycopg.errors.ReadOnlySqlTransaction) and isinstance(e2, psycopg.errors.ReadOnlySqlTransaction))
    s2.close(); s3.close()

    # L3 a session that set its own override BEFORE the flip is terminated by the close
    fence.open_gate(cfg, 1, 60)
    s = L.app(autocommit=True)
    s.execute("SET SESSION default_transaction_read_only = off")
    fence.close(cfg, "sim")
    err = raises(lambda: s.execute("INSERT INTO ledger (tag) VALUES ('L3-session-override')"))
    record("L3 a pre-flip session carrying a session-level override is terminated", err is not None and "L3-session-override" not in tags(L),
           type(err).__name__)

    # L4 mid-stream: a streaming writer in autocommit, one row per chunk, loses the database between two chunks
    fence.open_gate(cfg, 1, 60)
    s = L.app(autocommit=True)
    wrote = 0
    for i in range(6):
        if i == 3:
            fence.close(cfg, "sim: flip mid-stream")
        try:
            s.execute("INSERT INTO ledger (tag) VALUES (%s)", ("L4-chunk-%d" % i,))
            wrote += 1
        except psycopg.Error:
            try:
                s = L.app(autocommit=True)   # the pool reconnects, as Active Record does
            except psycopg.Error:
                pass
    got = [t for t in tags(L) if t.startswith("L4")]
    record("L4 a streaming writer stops committing at the flip", got == ["L4-chunk-0", "L4-chunk-1", "L4-chunk-2"], "committed=%s" % got)

    # L5 commits racing the close: every acknowledged commit is durable and none is acknowledged after the seal
    fence.open_gate(cfg, 1, 60)
    acked, stop, sealed_at = [], threading.Event(), [None]

    def writer(n):
        k = 0
        while not stop.is_set():
            try:
                with L.app() as c:
                    while not stop.is_set():
                        k += 1
                        tag = "L5-%d-%d" % (n, k)
                        c.execute("INSERT INTO ledger (tag) VALUES (%s)", (tag,))
                        c.commit()
                        acked.append((tag, time.monotonic()))
            except psycopg.Error:
                time.sleep(0.005)

    ths = [threading.Thread(target=writer, args=(n,)) for n in range(6)]
    [t.start() for t in ths]
    time.sleep(0.6)
    res = fence.close(cfg, "sim: race")
    sealed_at[0] = time.monotonic()
    count_at_seal = L.admin("SELECT count(*) FROM ledger WHERE tag LIKE 'L5-%%'")[0][0]
    lsn_at_seal = L.admin("SELECT pg_current_wal_insert_lsn()")[0][0]
    time.sleep(0.5)
    stop.set(); [t.join() for t in ths]
    present = set(t for t in tags(L) if t.startswith("L5"))
    lost = [t for t, _ in acked if t not in present]
    late = [t for t, at in acked if at > sealed_at[0]]
    count_after = L.admin("SELECT count(*) FROM ledger WHERE tag LIKE 'L5-%%'")[0][0]
    record("L5 commit/close race: no acknowledged commit lost, none acknowledged after the seal, nothing commits after it",
           res["sealed"] and not lost and not late and count_after == count_at_seal,
           "acked=%d rows=%d lost=%d late=%d terminated=%d seal_lsn=%s" % (len(acked), count_after, len(lost), len(late), res["terminated"], lsn_at_seal))

    # L6 a prepared (two-phase) transaction survives the termination: the fence must not call itself sealed
    fence.open_gate(cfg, 1, 60)
    s = L.app(autocommit=True)
    s.execute("BEGIN"); s.execute("INSERT INTO ledger (tag) VALUES ('L6-prepared')"); s.execute("PREPARE TRANSACTION 'fd08'")
    res = fence.close(cfg, "sim")
    record("L6 a prepared transaction keeps the fence unsealed (no seal is reported)", res["sealed"] is False and res["prepared"] == 1,
           "sealed=%s prepared=%s" % (res["sealed"], res["prepared"]))
    L.admin("ROLLBACK PREPARED 'fd08'")

    # L7 BOUNDARY: the fence is a session default. A stale writer that reconnects and overrides it can commit behind a
    # fence that still reports sealed.
    res = fence.close(cfg, "sim")
    ways = {}
    with psycopg.connect(L.dsn(user="billie_rails_runtime"), autocommit=True, options="-c default_transaction_read_only=off") as c:
        ways["PGOPTIONS at connect"] = raises(lambda: c.execute("INSERT INTO ledger (tag) VALUES ('L7-pgoptions')")) is None
    with L.app(autocommit=True) as c:
        c.execute("BEGIN"); c.execute("SET TRANSACTION READ WRITE")
        ways["SET TRANSACTION READ WRITE"] = raises(lambda: c.execute("INSERT INTO ledger (tag) VALUES ('L7-set-tx')")) is None
        c.execute("COMMIT")
    st = fence.state(cfg)
    record("L7 a runtime-role session that overrides the read-only default commits behind a closed fence, and fence.state still says sealed",
           True, "%s; state.sealed=%s rows=%s" % (ways, st["sealed"], [t for t in tags(L) if t.startswith("L7")]), boundary=True)

    # L8 the epoch gate function: what it guarantees when a writer does call it
    fence.open_gate(cfg, 3, 60)
    with L.app() as c:
        ok3 = raises(lambda: c.execute("SELECT billie_agent.assert_write_epoch(3)")) is None
        c.rollback()
        stale = raises(lambda: c.execute("SELECT billie_agent.assert_write_epoch(2)"))
        c.rollback()
    fence.close(cfg, "sim")
    with psycopg.connect(L.dsn(user="billie_rails_runtime"), options="-c default_transaction_read_only=off") as c:
        closed = raises(lambda: c.execute("SELECT billie_agent.assert_write_epoch(3)"))
    record("L8 billie_agent.assert_write_epoch refuses a stale epoch and a closed gate even for an overriding session",
           ok3 and stale is not None and closed is not None, "stale=%s closed=%s" % (type(stale).__name__, type(closed).__name__))
    used = subprocess.run(["grep", "-rIl", "assert_write_epoch", str(REPO / "app"), str(REPO / "lib"), str(REPO / "config"),
                           str(REPO / "services/identity-api/identity_api")], capture_output=True, text=True).stdout.split()
    record("L8b no application code calls assert_write_epoch (the epoch gate exists but is not wired in)", True,
           "callers=%s" % (used or "none"), boundary=True)

    # L9 power loss with the gate open: PostgreSQL comes back writable before any agent code has run
    fence.open_gate(cfg, 3, 60)
    L.stop("immediate"); L.start()
    with L.app(autocommit=True) as c:
        w = raises(lambda: c.execute("INSERT INTO ledger (tag) VALUES ('L9-after-crash')")) is None
    record("L9 after an unclean stop with the gate open the runtime role can write before the agent starts", True,
           "writable_before_agent=%s" % w, boundary=True)
    # ... and with the gate closed it stays closed across the crash
    fence.close(cfg, "sim")
    L.stop("immediate"); L.start()
    with L.app(autocommit=True) as c:
        e = raises(lambda: c.execute("INSERT INTO ledger (tag) VALUES ('L9-closed')"))
    record("L9b a closed fence survives an unclean stop (ALTER SYSTEM is durable)", isinstance(e, psycopg.errors.ReadOnlySqlTransaction))


# ---------------------------------------------------------------- standby: the Neon write fence row
SELECT = "SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1 FOR SHARE"
CLAIM = "UPDATE billie_release.write_fence SET epoch = %s, writer = 'cloud', updated_at = now() WHERE id = 1 AND epoch < %s"


class Fenced(Exception):
    pass


def cloud_begin(c, epoch):
    """lib/billie_write_fence.rb check!, statement for statement."""
    row = c.execute(SELECT).fetchone()
    if row and epoch > row[0]:
        c.execute(CLAIM, (epoch, epoch))
        row = c.execute(SELECT).fetchone()
    if not (row and row[0] == epoch and row[1] == "cloud"):
        c.rollback()
        raise Fenced()


def mac_bump(N, epoch, timeout="5s"):
    """FAILOVER_PROTOCOL.md 7.8 step 1."""
    with psycopg.connect(N.dsn(), autocommit=True) as a:
        a.execute("SET lock_timeout = '%s'" % timeout)
        a.execute("UPDATE billie_release.write_fence SET epoch = %s, writer = 'none' WHERE epoch < %s", (epoch, epoch))


def neon_scenarios(N):
    # N1 promotion: the first cloud write under epoch 3 claims the row; a second instance with the same epoch shares it
    a, b = N.app(), N.app()
    cloud_begin(a, 3); a.execute("INSERT INTO ledger (tag, epoch) VALUES ('N1-a', 3)")
    t = threading.Thread(target=lambda: (cloud_begin(b, 3), b.execute("INSERT INTO ledger (tag, epoch) VALUES ('N1-b', 3)"), b.commit()))
    t.start(); time.sleep(0.2); a.commit(); t.join()
    record("N1 two cloud instances under the granted epoch both commit", set(tags(N)) >= {"N1-a", "N1-b"})

    # N2 failback starts while a cloud transaction is in flight: the Mac's bump waits for it, later ones are refused
    cloud_begin(a, 3); a.execute("INSERT INTO ledger (tag, epoch) VALUES ('N2-in-flight', 3)")
    done = []
    t = threading.Thread(target=lambda: (mac_bump(N, 4), done.append(time.monotonic())))
    t.start(); time.sleep(0.4)
    waited = not done
    a.commit(); committed_at = time.monotonic(); t.join()
    late = raises(lambda: cloud_begin(b, 3), Fenced)
    record("N2 the Mac's fence bump waits for the in-flight cloud commit; the next stale-epoch transaction is refused",
           waited and done and done[0] >= committed_at and late is not None and "N2-in-flight" in tags(N))

    # N3 the stale-epoch cloud writer reconnects (new connection, same epoch): refused; equal epoch but writer none: refused
    with N.app() as c:
        e3 = raises(lambda: cloud_begin(c, 3), Fenced)
    with N.app() as c:
        e4 = raises(lambda: cloud_begin(c, 4), Fenced)
    record("N3 a stale-epoch writer reconnecting is refused; so is the failback epoch itself (writer none)", e3 is not None and e4 is not None)

    # N4 re-promotion during an interrupted failback (failback -> failover-write, epoch 5): Cloud can write again
    with N.app() as c:
        cloud_begin(c, 5); c.execute("INSERT INTO ledger (tag, epoch) VALUES ('N4-repromoted', 5)"); c.commit()
    record("N4 a newer coordinator epoch re-claims the fence after an interrupted failback", "N4-repromoted" in tags(N))
    mac_bump(N, 6)

    # N5 BOUNDARY: a cloud code path that skips the application check (thread, async job, GET before WS08) commits
    with N.app(autocommit=True) as c:
        ok = raises(lambda: c.execute("INSERT INTO ledger (tag, epoch) VALUES ('N5-unfenced', 3)")) is None
    record("N5 on Neon nothing at the database stops a runtime-role write that skips the fence check", True,
           "committed_after_bump=%s" % ok, boundary=True)

    # N6 ACL of the fence row: the runtime role cannot delete, insert or truncate it ...
    with N.app(autocommit=True) as c:
        d = raises(lambda: c.execute("DELETE FROM billie_release.write_fence"))
        i = raises(lambda: c.execute("INSERT INTO billie_release.write_fence (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET epoch = 0"))
        tr = raises(lambda: c.execute("TRUNCATE billie_release.write_fence"))
        dr = raises(lambda: c.execute("DROP TABLE billie_release.write_fence"))
    record("N6 the runtime role cannot delete, insert, truncate or drop the fence row", all(x is not None for x in (d, i, tr, dr)))
    # ... but it can rewrite it, including backwards
    with N.app(autocommit=True) as c:
        back = raises(lambda: c.execute("UPDATE billie_release.write_fence SET epoch = 3, writer = 'cloud'")) is None
    row = N.admin("SELECT epoch, writer FROM billie_release.write_fence")[0]
    record("N6b the runtime role can set the fence row to any value, also to an older epoch (UPDATE is granted, no monotonic guard)", True,
           "update_ok=%s row_now=%s" % (back, row), boundary=True)
    N.admin("UPDATE billie_release.write_fence SET epoch = 6, writer = 'none'")

    # N7 PROPOSED hardening (patch 01 for the migration lead): role default read-only + monotonic trigger on the fence row
    N.admin((SRC.parent / "01-neon-fence-hardening.sql").read_text())
    N.admin((SRC.parent / "01b-neon-role-read-only-default.sql").read_text())
    with N.app(autocommit=True) as c:
        unf = raises(lambda: c.execute("INSERT INTO ledger (tag) VALUES ('N7-unfenced')"))
    with N.app(autocommit=True) as c:
        c.execute("BEGIN")
        back = raises(lambda: (c.execute("SET TRANSACTION READ WRITE"), c.execute("UPDATE billie_release.write_fence SET epoch = 3, writer = 'cloud'")))
        c.execute("ROLLBACK")
    with N.app() as c:   # the fenced path: check first, then make this one transaction writable
        c.execute("SET TRANSACTION READ WRITE")
        cloud_begin(c, 7); c.execute("INSERT INTO ledger (tag, epoch) VALUES ('N7-fenced', 7)"); c.commit()
    with N.app() as c:
        c.execute("SET TRANSACTION READ WRITE")
        stale = raises(lambda: cloud_begin(c, 6), Fenced)
    record("N7 with the proposed hardening an unfenced write fails at the database, the row cannot go backwards, the fenced path still works",
           isinstance(unf, psycopg.errors.ReadOnlySqlTransaction) and back is not None and "N7-fenced" in tags(N) and stale is not None
           and "N7-unfenced" not in tags(N), "unfenced=%s backwards=%s" % (type(unf).__name__, type(back).__name__))


def main():
    L, N = Cluster("L"), Cluster("N")
    try:
        setup(L, N)
        local_scenarios(L)
        neon_scenarios(N)
    finally:
        L.destroy(); N.destroy()
        shutil.rmtree(HERE, ignore_errors=True) if not os.environ.get("FD08_SIM_DIR") else None
    bad = [n for n, t in RESULTS if t == "FAIL"]
    print("\n%d scenarios: %d PASS, %d BOUNDARY, %d FAIL" % (len(RESULTS), sum(t == "PASS" for _, t in RESULTS),
                                                           sum(t == "BOUNDARY" for _, t in RESULTS), len(bad)))
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
