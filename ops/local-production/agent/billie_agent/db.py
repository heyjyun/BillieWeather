"""Short-lived connections to the local Production cluster and the replication-slot queries.

The agent never keeps a connection open between operations (database renames during failback, restarts)."""
from __future__ import annotations

import struct

import psycopg

from . import util

RW_OPTIONS = "-c default_transaction_read_only=off -c statement_timeout=10000 -c lock_timeout=3000"


def connect(dsn, rw=True, dbname=None, timeout=5):
    """rw=True: an agent session that may write even while the fence is closed (agent bookkeeping only, never
    application data). rw=False: a plain session that sees the cluster default (used to verify the fence)."""
    kw = {"autocommit": True, "connect_timeout": timeout, "application_name": "billie-agent"}
    if rw:
        kw["options"] = RW_OPTIONS
    else:
        kw["options"] = "-c statement_timeout=10000"
    if dbname:
        kw["dbname"] = dbname
    return psycopg.connect(dsn, **kw)


def ping(dsn) -> bool:
    try:
        with connect(dsn, rw=False, timeout=3) as c:
            return c.execute("SELECT 1").fetchone()[0] == 1
    except Exception:
        return False


def slot_info(conn, slot):
    row = conn.execute(
        """SELECT active, wal_status, confirmed_flush_lsn::text,
                  pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)::bigint,
                  safe_wal_size, current_setting('max_slot_wal_keep_size'), database
             FROM pg_replication_slots WHERE slot_name = %s""", (slot,)).fetchone()
    if not row:
        return None
    keep = row[5]
    keep_bytes = None
    if keep and keep != "-1":
        units = {"kB": 2**10, "MB": 2**20, "GB": 2**30, "TB": 2**40}
        num = "".join(ch for ch in keep if ch.isdigit())
        unit = keep[len(num):].strip() or "MB"
        keep_bytes = int(num) * units.get(unit, 2**20)
    return {"active": row[0], "wal_status": row[1], "confirmed_flush_lsn": row[2], "retained_bytes": row[3],
            "safe_wal_size": row[4], "max_slot_wal_keep_bytes": keep_bytes, "database": row[6]}


def last_local_commit_lsn(conn, slot, publication):
    """FAILOVER_PROTOCOL.md 7.2: the end LSN of the newest transaction in the publication that logical decoding can
    see, i.e. the last COMMIT message when peeking to the end of the slot. This is the same LSN space as neon_sync's
    applied_lsn (end_lsn of the last applied commit). With nothing pending it is the slot's confirmed_flush_lsn
    (neon_sync advances the slot to the end LSN of the last applied commit). Not pg_current_wal_lsn(), which moves
    with background WAL. Returns None if the slot is missing or busy (then both LSNs are omitted)."""
    info = slot_info(conn, slot)
    if info is None or info["active"]:
        return None
    row = conn.execute(
        "SELECT data FROM pg_logical_slot_peek_binary_changes(%s, NULL, NULL, 'proto_version', '1', "
        "'publication_names', %s) WHERE get_byte(data, 0) = 67 ORDER BY lsn DESC LIMIT 1", (slot, publication)).fetchone()
    if row:
        data = bytes(row[0])
        # 'C', flags(1), commit_lsn(8), end_lsn(8), ts(8)
        return util.lsn_str(struct.unpack(">Q", data[10:18])[0])
    return info["confirmed_flush_lsn"]


def applied_lsn_local(conn, slot):
    """Conservative Neon-applied LSN read locally (no Neon wake-up): the slot is advanced only after the Neon commit,
    so confirmed_flush_lsn never exceeds what Neon applied."""
    info = slot_info(conn, slot)
    return info["confirmed_flush_lsn"] if info else None
