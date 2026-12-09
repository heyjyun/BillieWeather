#!/usr/bin/env python3
"""Local Production PostgreSQL -> Neon standby, incremental and idempotent (STATE.md decision D2).

Neon cannot subscribe to this Mac (no inbound ports), so we push: a logical replication slot on the local primary
(built-in `pgoutput`, read with pg_logical_slot_peek_binary_changes) is decoded here and applied to Neon over an
outbound connection.

Guarantees:
- Only complete source transactions are applied, several per Neon transaction, in commit order.
- The Neon transaction also writes `billie_standby.sync_state.applied_lsn` (the end LSN of the last applied source
  commit). The local slot is advanced only after that commit. A crash between the two replays transactions whose
  end LSN is <= applied_lsn: they are skipped, so a restart never double-applies.
- Row changes are applied by primary key (INSERT ... ON CONFLICT DO UPDATE, UPDATE/DELETE by key), so replaying
  changes on top of a snapshot taken after slot creation converges (used by `init`).
- Unchanged TOAST values ('u') are left untouched. TRUNCATE is propagated. When the target role may, user
  triggers are suppressed for the apply (session_replication_role = replica); Neon owner roles may not (verified
  2026-12-09), which is fine because the app has no user triggers. FK checks stay on there, so the initial copy must
  have no overlap with the slot: run `setup` and the copy during the cutover write freeze.
- Sequences are not carried by logical decoding; every batch copies local sequence state to Neon.
- Before applying, a schema fingerprint of the published tables must match on both sides, else exit 4.

Usage (URLs come from the environment, never from arguments, and are never printed):
  BILLIE_SYNC_SOURCE_URL   local primary (a role with REPLICATION and SELECT on all tables)
  BILLIE_SYNC_TARGET_URL   Neon direct (non-pooler) URL, table-owner role
  neon_sync.py setup                 create publication + slot on the source, state table on the target
  neon_sync.py run-once [--max N] [--epoch E] [--compensating --seal-lsn X/Y]
                                     apply pending complete transactions (exit 0 ok, 4 schema drift, 6 fenced:
                                     the standby has another writer, 7 missing row needs a re-copy,
                                     8 applied LSN would regress, 9 fence unreadable / missing (fail closed),
                                     10 fence epoch is ahead of --epoch, 11 commit or applied LSN beyond the seal)
                                     --compensating (FAILOVER_PROTOCOL.md 2a): the coordinator is in
                                     failover-readonly and the local database is sealed; push the remaining
                                     legitimate commits so Neon can catch up. Requires --epoch (the coordinator
                                     epoch the caller holds) and --seal-lsn (nothing past it is ever applied).
  neon_sync.py status [--json]       lag in bytes/transactions, applied LSN, slot health
  neon_sync.py verify [--json]       per-table row count + content checksum, source vs target (exit 5 on mismatch)
  neon_sync.py drop-slot             remove the slot (stops WAL retention), e.g. before re-initialising
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import struct
import sys
import time

import psycopg
from psycopg import sql

SLOT = os.environ.get("BILLIE_SYNC_SLOT", "billie_neon_standby")
PUB = os.environ.get("BILLIE_SYNC_PUBLICATION", "billie_standby")
SCHEMAS = tuple(s for s in os.environ.get("BILLIE_SYNC_SCHEMAS", "public,identity,billie_release").split(",") if s)
STATE_SCHEMA = "billie_standby"
# Never replicated: the write fence is owned per side (the coordinator promotes Neon by writing it there).
EXCLUDED = {("billie_release", "write_fence")}
LOCK_KEY = 7243019001          # pg_advisory_xact_lock key on the target: one applier at a time
FENCE_LOCK_TIMEOUT = os.environ.get("BILLIE_SYNC_FENCE_LOCK_TIMEOUT", "15s")   # wait for a promotion holding the fence row
LAG_ALERT_BYTES = int(os.environ.get("BILLIE_SYNC_LAG_ALERT_BYTES", str(512 * 1024 * 1024)))


class Fenced(Exception):
    """The standby has another writer (failover); the applier must not touch it."""


class MissingRow(Exception):
    """An UPDATE found no target row and cannot be rebuilt (unchanged TOAST): the standby needs a re-copy."""
# Tables that exist only on the standby (never published, never compared): the Cloud write fence (fence.sql).
STANDBY_ONLY = ("billie_release.write_fence",)


# ---------------------------------------------------------------- pgoutput (protocol version 1) decoding
class Reader:
    def __init__(self, data: bytes):
        self.b, self.i = data, 0

    def take(self, n):
        v = self.b[self.i:self.i + n]
        self.i += n
        return v

    def u8(self): return self.take(1)[0]
    def i16(self): return struct.unpack(">h", self.take(2))[0]
    def i32(self): return struct.unpack(">i", self.take(4))[0]
    def u32(self): return struct.unpack(">I", self.take(4))[0]
    def i64(self): return struct.unpack(">q", self.take(8))[0]
    def u64(self): return struct.unpack(">Q", self.take(8))[0]

    def cstr(self):
        j = self.b.index(b"\0", self.i)
        v = self.b[self.i:j].decode()
        self.i = j + 1
        return v

    def tuple(self):
        cols = []
        for _ in range(self.i16()):
            kind = chr(self.u8())
            if kind == "n":
                cols.append(("n", None))
            elif kind == "u":
                cols.append(("u", None))
            elif kind == "t":
                cols.append(("t", self.take(self.i32()).decode()))
            else:
                raise ValueError(f"unsupported tuple kind {kind!r}")
        return cols


def decode(data: bytes):
    r = Reader(bytes(data))
    t = chr(r.u8())
    if t == "B":
        return {"t": "B", "final_lsn": r.u64(), "ts": r.i64(), "xid": r.u32()}
    if t == "C":
        r.u8()
        return {"t": "C", "commit_lsn": r.u64(), "end_lsn": r.u64(), "ts": r.i64()}
    if t == "R":
        rel = {"t": "R", "relid": r.u32(), "schema": r.cstr(), "name": r.cstr(), "replident": chr(r.u8())}
        n = r.i16()
        rel["cols"] = [{"key": bool(r.u8() & 1), "name": r.cstr(), "type": r.u32(), "typmod": r.i32()} for _ in range(n)]
        return rel
    if t == "I":
        relid = r.u32(); assert chr(r.u8()) == "N"
        return {"t": "I", "relid": relid, "new": r.tuple()}
    if t == "U":
        relid = r.u32(); old = None; k = chr(r.u8())
        if k in "KO":
            old = r.tuple(); k = chr(r.u8())
        assert k == "N"
        return {"t": "U", "relid": relid, "old": old, "new": r.tuple()}
    if t == "D":
        relid = r.u32(); k = chr(r.u8()); assert k in "KO"
        return {"t": "D", "relid": relid, "old": r.tuple()}
    if t == "T":
        n = r.i32(); opts = r.u8()
        return {"t": "T", "relids": [r.u32() for _ in range(n)], "cascade": bool(opts & 1), "restart": bool(opts & 2)}
    if t in "YOM":
        return {"t": t}
    raise ValueError(f"unsupported pgoutput message {t!r}")


def lsn_str(v: int) -> str:
    return f"{v >> 32:X}/{v & 0xFFFFFFFF:X}"


def lsn_int(s: str) -> int:
    hi, lo = s.split("/")
    return (int(hi, 16) << 32) | int(lo, 16)


# ---------------------------------------------------------------- connections and catalog helpers
def connect(var, **kw):
    url = os.environ.get(var)
    if not url:
        sys.exit(f"{var} is not set")
    # Identical text output on both sides (verify hashes row text; timestamptz depends on TimeZone).
    opts = "-c TimeZone=UTC -c DateStyle=ISO,MDY -c IntervalStyle=postgres -c extra_float_digits=1"
    return psycopg.connect(url, options=opts, **kw)


def fingerprint(conn) -> tuple[str, dict]:
    rows = conn.execute(
        """SELECT n.nspname, c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnum
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
            WHERE c.relkind IN ('r','p') AND n.nspname = ANY(%s)
              AND (n.nspname || '.' || c.relname) <> ALL(%s)
            ORDER BY 1, 2, a.attname""", (list(SCHEMAS), list(STANDBY_ONLY))).fetchall()
    tables: dict = {}
    for s, t, col, typ, _ in rows:
        if (s, t) in EXCLUDED:
            continue
        tables.setdefault(f"{s}.{t}", []).append(f"{col}:{typ}")
    blob = json.dumps(tables, sort_keys=True).encode()
    return hashlib.sha256(blob).hexdigest(), tables


def ensure_target_state(tgt):
    tgt.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_KEY,))
    tgt.execute(f"CREATE SCHEMA IF NOT EXISTS {STATE_SCHEMA}")
    tgt.execute(f"""CREATE TABLE IF NOT EXISTS {STATE_SCHEMA}.sync_state (
        id int PRIMARY KEY DEFAULT 1 CHECK (id = 1), applied_lsn pg_lsn NOT NULL DEFAULT '0/0',
        applied_at timestamptz, source_commit_ts timestamptz, transactions bigint NOT NULL DEFAULT 0,
        schema_fingerprint text)""")
    # Attribution of every applied batch (D3): which coordinator epoch and mode the applier ran under. Added
    # idempotently; checked first so a steady-state run takes no ACCESS EXCLUSIVE lock.
    have = {r[0] for r in tgt.execute("SELECT column_name FROM information_schema.columns WHERE table_schema = %s "
                                       "AND table_name = 'sync_state'", (STATE_SCHEMA,)).fetchall()}
    if not {"applied_epoch", "applied_mode"} <= have:
        tgt.execute(f"ALTER TABLE {STATE_SCHEMA}.sync_state ADD COLUMN IF NOT EXISTS applied_epoch bigint, "
                    f"ADD COLUMN IF NOT EXISTS applied_mode text")
    tgt.execute(f"INSERT INTO {STATE_SCHEMA}.sync_state (id) VALUES (1) ON CONFLICT DO NOTHING")


def target_state(tgt):
    row = tgt.execute(f"SELECT applied_lsn::text, applied_at, transactions FROM {STATE_SCHEMA}.sync_state WHERE id = 1").fetchone()
    return {"applied_lsn": row[0], "applied_at": row[1], "transactions": row[2]} if row else None


def neon_facts(tgt):
    """What the coordinator needs to judge Neon (neon-report): applied LSN, who applied it, and the write fence."""
    out = {"applied_lsn": None, "applied_epoch": None, "applied_mode": None, "transactions": None,
           "fence_epoch": None, "fence_writer": None}
    cols = {r[0] for r in tgt.execute("SELECT column_name FROM information_schema.columns WHERE table_schema = %s "
                                       "AND table_name = 'sync_state'", (STATE_SCHEMA,)).fetchall()}
    extra = ", applied_epoch, applied_mode" if {"applied_epoch", "applied_mode"} <= cols else ", NULL, NULL"
    # Read-only: a target that never ran setup (for example a scratch-to-scratch self-compare) has no sync_state;
    # report nulls instead of failing. Nothing is ever created here, on Neon or anywhere else.
    row = (tgt.execute(f"SELECT applied_lsn::text, transactions{extra} FROM {STATE_SCHEMA}.sync_state WHERE id = 1").fetchone()
           if cols else None)
    if row:
        out.update(applied_lsn=row[0], transactions=row[1], applied_epoch=row[2], applied_mode=row[3])
    if tgt.execute("SELECT to_regclass('billie_release.write_fence')").fetchone()[0]:
        f = tgt.execute("SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1").fetchone()
        if f:
            out.update(fence_epoch=f[0], fence_writer=f[1])
    return out


# ---------------------------------------------------------------- commands
def cmd_setup(args):
    with connect("BILLIE_SYNC_SOURCE_URL", autocommit=True) as src:
        if src.execute("SHOW wal_level").fetchone()[0] != "logical":
            sys.exit("source wal_level must be logical")
        if not src.execute("SELECT 1 FROM pg_publication WHERE pubname = %s", (PUB,)).fetchone():
            src.execute(sql.SQL("CREATE PUBLICATION {} FOR TABLES IN SCHEMA {}").format(
                sql.Identifier(PUB), sql.SQL(", ").join(map(sql.Identifier, SCHEMAS))))
        # Every published table needs a primary key (the apply is keyed on it).
        nopk = src.execute("""SELECT n.nspname||'.'||c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE c.relkind='r' AND n.nspname = ANY(%s)
              AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid=c.oid AND i.indisprimary)""", (list(SCHEMAS),)).fetchall()
        if nopk:
            sys.exit("tables without a primary key: " + ", ".join(r[0] for r in nopk))
        row = src.execute("SELECT confirmed_flush_lsn::text FROM pg_replication_slots WHERE slot_name = %s", (SLOT,)).fetchone()
        if not row:
            row = src.execute("SELECT lsn::text FROM pg_create_logical_replication_slot(%s, 'pgoutput')", (SLOT,)).fetchone()
        print(json.dumps({"slot": SLOT, "publication": PUB, "start_lsn": row[0]}))
    with connect("BILLIE_SYNC_TARGET_URL") as tgt:
        ensure_target_state(tgt)


def apply_change(cur, rel, msg):
    tbl = sql.Identifier(rel["schema"], rel["name"])
    cols = rel["cols"]
    keys = [c["name"] for c in cols if c["key"]]
    if not keys:
        raise RuntimeError(f"{rel['schema']}.{rel['name']} has no replica identity key")
    t = msg["t"]
    if t == "I":
        names = [c["name"] for c, (k, _) in zip(cols, msg["new"]) if k != "u"]
        vals = [v for (k, v) in msg["new"] if k != "u"]
        upd = [n for n in names if n not in keys]
        q = sql.SQL("INSERT INTO {} ({}) VALUES ({}) ON CONFLICT ({}) DO ").format(
            tbl, sql.SQL(", ").join(map(sql.Identifier, names)), sql.SQL(", ").join(sql.Placeholder() * len(names)),
            sql.SQL(", ").join(map(sql.Identifier, keys)))
        q += (sql.SQL("UPDATE SET {}").format(sql.SQL(", ").join(
            sql.SQL("{0} = EXCLUDED.{0}").format(sql.Identifier(n)) for n in upd)) if upd else sql.SQL("NOTHING"))
        cur.execute(q, vals)
    elif t == "U":
        new = msg["new"]
        keysrc = msg["old"] or new
        where = [(c["name"], v) for c, (k, v) in zip(cols, keysrc) if c["key"]]
        sets = [(c["name"], v) for c, (k, v) in zip(cols, new) if k != "u"]
        q = sql.SQL("UPDATE {} SET {} WHERE {}").format(
            tbl, sql.SQL(", ").join(sql.SQL("{} = %s").format(sql.Identifier(n)) for n, _ in sets),
            sql.SQL(" AND ").join(sql.SQL("{} = %s").format(sql.Identifier(n)) for n, _ in where))
        cur.execute(q, [v for _, v in sets] + [v for _, v in where])
        if cur.rowcount == 0:
            if any(k == "u" for k, _ in new):
                raise MissingRow(f"{rel['schema']}.{rel['name']}")
            # Row missing on the target (e.g. snapshot taken before its insert was visible): insert it.
            apply_change(cur, rel, {"t": "I", "new": new})
    elif t == "D":
        where = [(c["name"], v) for c, (k, v) in zip(cols, msg["old"]) if c["key"]]
        cur.execute(sql.SQL("DELETE FROM {} WHERE {}").format(
            tbl, sql.SQL(" AND ").join(sql.SQL("{} = %s").format(sql.Identifier(n)) for n, _ in where)),
            [v for _, v in where])


def copy_sequences(src, cur):
    """Copy sequence positions forward only: never move a standby sequence backwards (it may have been used)."""
    for schema, name, last, called in src.execute(
            """SELECT s.schemaname, s.sequencename, COALESCE(s.last_value, sq.seqstart), s.last_value IS NOT NULL
                 FROM pg_sequences s JOIN pg_class c ON c.relname = s.sequencename
                 JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = s.schemaname
                 JOIN pg_sequence sq ON sq.seqrelid = c.oid
                WHERE s.schemaname = ANY(%s)""", (list(SCHEMAS),)).fetchall():
        if not called:
            continue
        cur.execute(sql.SQL("SELECT setval(%s, GREATEST((SELECT last_value FROM {}), %s), true)").format(
            sql.Identifier(schema, name)), (f'"{schema}"."{name}"', last))


_batch_hook = None   # tests only: called after each applied source transaction (index, end_lsn)


def _emit(obj):
    print(json.dumps(obj))


def check_fence(cur, compensating, epoch):
    """Compare-and-swap guard, run inside the apply transaction. Takes the write_fence row FOR UPDATE: a promotion
    that wants the row waits until this batch commits or aborts, and one that already holds it is seen here.
    Returns (exit code, output) when the applier must stop, else None. Any state this cannot read is a stop when
    compensating (fail closed)."""
    try:
        cur.execute(sql.SQL("SET LOCAL lock_timeout = {}").format(sql.Literal(FENCE_LOCK_TIMEOUT)))
        if not cur.execute("SELECT to_regclass('billie_release.write_fence')").fetchone()[0]:
            if compensating:
                return 9, {"ok": False, "error": "fence_missing"}
            return None
        row = cur.execute("SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1 FOR UPDATE").fetchone()
    except (psycopg.errors.LockNotAvailable, psycopg.errors.InsufficientPrivilege, psycopg.errors.UndefinedTable) as e:
        return 9, {"ok": False, "error": "fence_unavailable", "detail": type(e).__name__}
    if row is None:
        if compensating:
            return 9, {"ok": False, "error": "fence_row_missing"}
        return None
    f_epoch, f_writer = row
    if f_writer not in ("local", "none"):
        return 6, {"ok": False, "error": "fenced", "writers": [f_writer], "fence_epoch": f_epoch}
    if epoch is not None and f_epoch > epoch:
        return 10, {"ok": False, "error": "epoch_moved", "fence_epoch": f_epoch, "epoch": epoch, "writer": f_writer}
    return None


def cmd_run_once(args):
    started = time.time()
    compensating = bool(getattr(args, "compensating", False))
    epoch = getattr(args, "epoch", None)
    seal = lsn_int(args.seal_lsn) if getattr(args, "seal_lsn", None) else None
    if compensating and (epoch is None or seal is None):
        _emit({"ok": False, "error": "compensating_requires_epoch_and_seal_lsn"})
        return 2
    with connect("BILLIE_SYNC_SOURCE_URL", autocommit=True) as src, connect("BILLIE_SYNC_TARGET_URL") as tgt:
        # Serialize whole runs on the source too: a logical slot can be read by one session at a time.
        src.execute("SELECT pg_advisory_lock(%s)", (LOCK_KEY,))
        ensure_target_state(tgt)
        tgt.commit()
        fp_src, tabs_src = fingerprint(src)
        fp_tgt, tabs_tgt = fingerprint(tgt)
        if fp_src != fp_tgt:
            diff = sorted(t for t in set(tabs_src) | set(tabs_tgt) if tabs_src.get(t) != tabs_tgt.get(t))
            _emit({"ok": False, "error": "schema_drift", "tables": diff[:20]})
            return 4
        rows = src.execute(
            "SELECT lsn::text, data FROM pg_logical_slot_peek_binary_changes(%s, NULL, %s, "
            "'proto_version', '1', 'publication_names', %s)", (SLOT, args.max, PUB)).fetchall()
        rels: dict = {}
        txn: list = []
        complete: list = []           # list of (end_lsn, ts, [msgs])
        for _lsn, data in rows:
            m = decode(data)
            if m["t"] == "R":
                rels[m["relid"]] = m
                txn.append(m)
            elif m["t"] == "B":
                txn = []
            elif m["t"] == "C":
                complete.append((m["end_lsn"], m["ts"], txn))
                txn = []
            elif m["t"] in "IUDT":
                txn.append(m)
        n_changes = 0
        with tgt.cursor() as cur:
            # One applier at a time, and the applied LSN is re-read under the lock (a concurrent run that peeked
            # older changes must not commit them over newer ones).
            cur.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_KEY,))
            applied = lsn_int(cur.execute(
                f"SELECT applied_lsn::text FROM {STATE_SCHEMA}.sync_state WHERE id = 1 FOR UPDATE").fetchone()[0])
            # Writer fence (FAILOVER_PROTOCOL.md 2a): the CAS on epoch/writer happens here, in the same
            # transaction as the batch and while holding the fence row, so a promotion cannot slip in between.
            stop = check_fence(cur, compensating, epoch)
            if stop:
                tgt.rollback()
                _emit(stop[1])
                return stop[0]
            if seal is not None and applied > seal:
                tgt.rollback()
                _emit({"ok": False, "error": "applied_beyond_seal", "applied_lsn": lsn_str(applied), "seal_lsn": lsn_str(seal)})
                return 11
            beyond = [c[0] for c in complete if seal is not None and c[0] > seal]
            if beyond and compensating:
                # The local database is fenced read-only at the seal: a commit past it means the fence leaked.
                # Apply nothing, report, and let the coordinator open an incident.
                tgt.rollback()
                _emit({"ok": False, "error": "lsn_beyond_seal", "first_beyond": lsn_str(beyond[0]),
                       "seal_lsn": lsn_str(seal), "count": len(beyond)})
                return 11
            todo = [c for c in complete if c[0] > applied and (seal is None or c[0] <= seal)]
            last_end = applied
            # Suppress user triggers on the standby when the role may (superuser); Neon owner roles may not, and the
            # app defines no user triggers. FK checks stay on: source transactions are applied whole and in commit
            # order, so they hold as they did on the source. The initial copy is taken under the write freeze.
            cur.execute("SAVEPOINT srr")
            try:
                cur.execute("SET LOCAL session_replication_role = replica")
                cur.execute("RELEASE SAVEPOINT srr")
            except psycopg.errors.InsufficientPrivilege:
                cur.execute("ROLLBACK TO SAVEPOINT srr")
            for idx, (end_lsn, ts, msgs) in enumerate(todo):
                for m in msgs:
                    if m["t"] == "R":
                        rels[m["relid"]] = m
                    elif m["t"] == "T":
                        names = [sql.Identifier(rels[r]["schema"], rels[r]["name"]) for r in m["relids"]
                                 if (rels[r]["schema"], rels[r]["name"]) not in EXCLUDED]
                        if not names:
                            continue
                        cur.execute(sql.SQL("TRUNCATE {}{}{}").format(
                            sql.SQL(", ").join(names), sql.SQL(" RESTART IDENTITY" if m["restart"] else ""),
                            sql.SQL(" CASCADE" if m["cascade"] else "")))
                        n_changes += 1
                    else:
                        rel = rels[m["relid"]]
                        if (rel["schema"], rel["name"]) in EXCLUDED:
                            continue
                        try:
                            apply_change(cur, rel, m)
                        except MissingRow as e:
                            tgt.rollback()
                            _emit({"ok": False, "error": "missing_row_requires_recopy", "table": str(e)})
                            return 7
                        n_changes += 1
                last_end = end_lsn
                if _batch_hook:
                    _batch_hook(idx, end_lsn)
            copy_sequences(src, cur)
            cur.execute(f"""UPDATE {STATE_SCHEMA}.sync_state SET applied_lsn = %s::pg_lsn, applied_at = now(),
                transactions = transactions + %s, schema_fingerprint = %s, applied_epoch = COALESCE(%s, applied_epoch),
                applied_mode = %s WHERE id = 1 AND applied_lsn <= %s::pg_lsn""",
                        (lsn_str(last_end), len(todo), fp_src, epoch, "compensating" if compensating else "normal",
                         lsn_str(last_end)))
            if cur.rowcount != 1:
                tgt.rollback()
                _emit({"ok": False, "error": "applied_lsn_would_regress"})
                return 8
        tgt.commit()
        ackable = [c[0] for c in complete if c[0] <= last_end]
        if ackable:
            # Acknowledge only after the target commit, and never past what Neon holds (a seal can cap the batch);
            # replays of <= applied_lsn are skipped above.
            src.execute("SELECT pg_replication_slot_advance(%s, %s::pg_lsn)", (SLOT, lsn_str(max(ackable))))
        _emit({"ok": True, "transactions": len(todo), "skipped": len(complete) - len(todo),
               "changes": n_changes, "applied_lsn": lsn_str(last_end), "mode": "compensating" if compensating else "normal",
               "seconds": round(time.time() - started, 3)})
        return 0


def cmd_status(args):
    with connect("BILLIE_SYNC_SOURCE_URL", autocommit=True) as src:
        slot = src.execute(
            """SELECT active, wal_status, confirmed_flush_lsn::text,
                      pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn)::bigint,
                      pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)::bigint, pg_current_wal_lsn()::text
                 FROM pg_replication_slots WHERE slot_name = %s""", (SLOT,)).fetchone()
    out = {"slot": SLOT, "present": bool(slot), "alerts": [] if slot else ["slot_missing"]}
    if slot:
        out.update(active=slot[0], wal_status=slot[1], confirmed_flush_lsn=slot[2], lag_bytes=slot[3],
                   retained_wal_bytes=slot[4], current_lsn=slot[5])
        alerts = []
        if slot[1] != "reserved":
            alerts.append(f"wal_status={slot[1]}")      # 'extended'/'unreserved' near the cap, 'lost' = re-init needed
        if (slot[3] or 0) > LAG_ALERT_BYTES:
            alerts.append("lag_bytes_over_threshold")
        out["alerts"] = alerts
    try:
        with connect("BILLIE_SYNC_TARGET_URL", connect_timeout=20) as tgt:
            st = target_state(tgt)
        out["target"] = {k: (v.isoformat() if hasattr(v, "isoformat") else v) for k, v in (st or {}).items()}
    except Exception as e:  # target unreachable is a status, not a crash
        out["target_error"] = type(e).__name__
    print(json.dumps(out, default=str))
    return 0


def table_digest(conn, schema, table):
    pk = conn.execute("""SELECT string_agg(quote_ident(a.attname), ',' ORDER BY k.ord)
          FROM pg_index i CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
         WHERE i.indrelid = %s::regclass AND i.indisprimary""", (f'"{schema}"."{table}"',)).fetchone()[0]
    q = sql.SQL("SELECT count(*), md5(COALESCE(string_agg(md5(t::text), '' ORDER BY {}), '')) FROM {} t").format(
        sql.SQL(pk), sql.Identifier(schema, table))
    return conn.execute(q).fetchone()


def cmd_verify(args):
    bad, report = [], {}
    with connect("BILLIE_SYNC_SOURCE_URL") as src, connect("BILLIE_SYNC_TARGET_URL") as tgt:
        src.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        _, tabs = fingerprint(src)
        for full in sorted(tabs):
            s, t = full.split(".", 1)
            a, b = table_digest(src, s, t), table_digest(tgt, s, t)
            report[full] = {"rows": a[0], "match": a == b}
            if a != b:
                bad.append(full)
        facts = neon_facts(tgt)
    print(json.dumps({"ok": not bad, "tables": len(report), "mismatched": bad,
                      "rows": sum(v["rows"] for v in report.values()), "neon": facts}))
    return 0 if not bad else 5


def cmd_facts(args):
    """What Neon says about itself (applied LSN, who applied it, write fence), for the coordinator's neon-report."""
    with connect("BILLIE_SYNC_TARGET_URL", connect_timeout=20) as tgt:
        print(json.dumps({"ok": True, "neon": neon_facts(tgt)}))
    return 0


def cmd_drop_slot(args):
    with connect("BILLIE_SYNC_SOURCE_URL", autocommit=True) as src:
        src.execute("SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots WHERE slot_name = %s", (SLOT,))
    return 0


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("setup")
    r = sub.add_parser("run-once"); r.add_argument("--max", type=int, default=200000)
    r.add_argument("--epoch", type=int, help="coordinator epoch the caller holds (fence CAS)")
    r.add_argument("--seal-lsn", help="never apply a commit whose end LSN is above this (X/Y)")
    r.add_argument("--compensating", action="store_true", help="failover-readonly catch-up of a sealed primary")
    sub.add_parser("facts")
    sub.add_parser("status"); sub.add_parser("verify"); sub.add_parser("drop-slot")
    a = p.parse_args(argv)
    fn = {"facts": cmd_facts, "setup": cmd_setup, "run-once": cmd_run_once, "status": cmd_status, "verify": cmd_verify,
          "drop-slot": cmd_drop_slot}[a.cmd]
    return fn(a) or 0


if __name__ == "__main__":
    sys.exit(main())
