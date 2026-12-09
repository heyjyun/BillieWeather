"""Database-level local write fence (FAILOVER_PROTOCOL.md 7.4/7.5).

close():
  1. write the gate file closed (Rails/identity/jobs read it, section 8.3);
  2. ALTER SYSTEM SET default_transaction_read_only = on; SELECT pg_reload_conf();
  3. wait until a fresh plain session sees 'on' and take T = clock_timestamp() there. The postmaster has then
     reloaded and signalled every backend; a backend applies the reload before it executes its next command, so
     every transaction that starts after T is read-only;
  4. terminate every non-superuser client backend (application roles, jobs, psql, migrations) that started before T (pg_terminate_backend with a
     wait). That aborts any transaction that may still be read-write, including idle-in-transaction ones and sessions
     that might carry a session-level override. After this nothing can commit an application write;
  5. check for holes: per-role/database overrides of default_transaction_read_only, prepared transactions;
  6. record the closure in billie_agent.lease (not replicated to Neon).
The fence counts as sealed (writable:false may be reported) only when 3-6 hold.

open(): only after a granted lease (the caller checks epoch and deadline). RESET the setting, reload, record epoch
and deadline.

Threat model: the fence stops honest application code from writing. A runtime role could still run
`SET default_transaction_read_only = off` itself; the application never does, and the check in 5 catches
persistent overrides.
"""
from __future__ import annotations

import time

from . import db, util

SCHEMA_SQL = """
CREATE SCHEMA IF NOT EXISTS billie_agent;
CREATE TABLE IF NOT EXISTS billie_agent.lease (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  epoch bigint NOT NULL DEFAULT 0,
  writer text NOT NULL DEFAULT 'none',
  gate_open boolean NOT NULL DEFAULT false,
  deadline_at timestamptz,
  opened_at timestamptz,
  closed_at timestamptz,
  reason text,
  updated_at timestamptz NOT NULL DEFAULT now());
INSERT INTO billie_agent.lease (id) VALUES (1) ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION billie_agent.assert_write_epoch(expected bigint) RETURNS bigint
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE r record;
BEGIN
  SELECT epoch, gate_open, deadline_at INTO r FROM billie_agent.lease WHERE id = 1 FOR SHARE;
  IF NOT FOUND OR NOT r.gate_open OR r.epoch <> expected OR r.deadline_at IS NULL OR r.deadline_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'billie write gate closed or epoch changed (expected %, have %)', expected, COALESCE(r.epoch, -1)
      USING ERRCODE = '25006';
  END IF;
  RETURN r.epoch;
END $$;
REVOKE ALL ON FUNCTION billie_agent.assert_write_epoch(bigint) FROM PUBLIC;
"""


class FenceError(Exception):
    pass


def ensure_schema(conn, roles):
    conn.execute(SCHEMA_SQL)
    existing = [r[0] for r in conn.execute("SELECT rolname FROM pg_roles WHERE rolname = ANY(%s)", (list(roles),)).fetchall()]
    for r in existing:
        q = '"%s"' % r.replace('"', '""')
        conn.execute("GRANT USAGE ON SCHEMA billie_agent TO " + q)
        conn.execute("GRANT SELECT ON billie_agent.lease TO " + q)
        conn.execute("GRANT EXECUTE ON FUNCTION billie_agent.assert_write_epoch(bigint) TO " + q)


def _wait_setting(dsn, want, timeout=5.0):
    """Wait until a fresh plain session sees default_transaction_read_only = want; return the server time then."""
    end = time.time() + timeout
    while True:
        with db.connect(dsn, rw=False) as c:
            v, t = c.execute("SELECT current_setting('default_transaction_read_only'), clock_timestamp()").fetchone()
            if v == want:
                return t
        if time.time() > end:
            raise FenceError("reload not applied within %.0f s (setting %s)" % (timeout, v))
        time.sleep(0.05)


def _overrides(conn):
    rows = conn.execute(
        """SELECT COALESCE(r.rolname, '*'), COALESCE(d.datname, '*'), cfg
             FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid = s.setrole
             LEFT JOIN pg_database d ON d.oid = s.setdatabase, unnest(s.setconfig) cfg
            WHERE cfg ILIKE 'default_transaction_read_only=%%' OR cfg ILIKE 'transaction_read_only=%%'""").fetchall()
    return ["%s@%s:%s" % r for r in rows]


def _pre_fence_backends(conn, roles, t, all_nonsuper=True):
    """Client backends that started before the fence took effect: every non-superuser role (default), or only the
    listed roles (BILLIE_FENCE_SCOPE=roles)."""
    who = ("usename IN (SELECT rolname FROM pg_roles WHERE NOT rolsuper)" if all_nonsuper else "usename = ANY(%s)")
    args = (t,) if all_nonsuper else (list(roles), t)
    q = ("SELECT pid FROM pg_stat_activity WHERE backend_type = 'client backend' AND " + who +
         " AND backend_start < %s AND pid <> pg_backend_pid()")
    return [r[0] for r in conn.execute(q, args).fetchall()]


def gate_doc(epoch, deadline_unix):
    """Lease file contract of APP_CHANGES.md section 4 (BILLIE_JOB_LEASE_FILE), plus the agent's own fields."""
    return {"open": True, "writable": True, "writer": "local", "epoch": epoch,
            "lease_expires_at": deadline_unix if deadline_unix is not None else 0, "deadline_unix": deadline_unix,
            "reason": "lease"}


def write_gate_file(path, data):
    util.write_json(path, data, mode=0o644)


def close(cfg, reason, log=None, gate_file=None):
    log = log or (lambda *a, **k: None)
    started = time.time()
    gate_file = gate_file or (cfg.state / "write-gate.json")
    write_gate_file(gate_file, {"open": False, "writable": False, "writer": "none", "reason": reason,
                                "closed_at_unix": started, "epoch": None, "lease_expires_at": 0, "deadline_unix": None})
    t_cfg = None
    try:   # already closed by an earlier close(): keep its fence time (do not drop sessions opened read-only since)
        st = state(cfg)
        if st["read_only"] and st["gate_open_row"] is False and st["closed_at_ts"] is not None:
            t_cfg = st["closed_at_ts"]
    except Exception:
        t_cfg = None
    if t_cfg is None:
        with db.connect(cfg.pg_dsn) as a:
            a.execute("ALTER SYSTEM SET default_transaction_read_only = on")
            a.execute("SELECT pg_reload_conf()")
        t_cfg = _wait_setting(cfg.pg_dsn, "on")
    terminated = 0
    with db.connect(cfg.pg_dsn) as a:
        remaining = []
        for _ in range(20):
            remaining = _pre_fence_backends(a, cfg.fence_roles, t_cfg, cfg.fence_all_nonsuper)
            if not remaining:
                break
            terminated += len(remaining)
            a.execute("SELECT pg_terminate_backend(pid, 2000) FROM unnest(%s::int[]) AS pid", (remaining,))
        remaining = _pre_fence_backends(a, cfg.fence_roles, t_cfg, cfg.fence_all_nonsuper)
        overrides = _overrides(a)
        prepared = a.execute("SELECT count(*) FROM pg_prepared_xacts").fetchone()[0]
        try:
            ensure_schema(a, cfg.fence_roles)
            a.execute("UPDATE billie_agent.lease SET gate_open = false, closed_at = %s, reason = COALESCE("
                      "CASE WHEN gate_open THEN NULL ELSE reason END, %s), updated_at = now() WHERE id = 1",
                      (t_cfg, reason[:200]))
        except Exception as e:  # bookkeeping only; the GUC + termination is the barrier
            log("fence-bookkeeping-failed", error=type(e).__name__)
    sealed = not remaining and not overrides and prepared == 0
    res = {"closed": True, "sealed": sealed, "closed_at": t_cfg.isoformat(), "terminated": terminated,
           "remaining": len(remaining), "overrides": overrides, "prepared": prepared, "reason": reason,
           "seconds": round(time.time() - started, 3)}
    log("fence-closed", **res)
    return res


def open_gate(cfg, epoch, remaining_s, log=None, gate_file=None, deadline_unix=None):
    log = log or (lambda *a, **k: None)
    gate_file = gate_file or (cfg.state / "write-gate.json")
    with db.connect(cfg.pg_dsn) as a:
        ensure_schema(a, cfg.fence_roles)
        a.execute("""UPDATE billie_agent.lease SET gate_open = true, epoch = %s, writer = 'local',
                       deadline_at = clock_timestamp() + make_interval(secs => %s), opened_at = clock_timestamp(),
                       reason = 'lease', updated_at = now() WHERE id = 1""", (epoch, max(0.0, remaining_s)))
        a.execute("ALTER SYSTEM RESET default_transaction_read_only")
        a.execute("SELECT pg_reload_conf()")
    _wait_setting(cfg.pg_dsn, "off")
    write_gate_file(gate_file, gate_doc(epoch, deadline_unix))
    log("fence-opened", epoch=epoch, remaining_s=round(remaining_s, 1))


def renew(cfg, epoch, remaining_s, gate_file=None, deadline_unix=None):
    """Extend the recorded deadline while the gate stays open (no reload)."""
    gate_file = gate_file or (cfg.state / "write-gate.json")
    with db.connect(cfg.pg_dsn) as a:
        a.execute("""UPDATE billie_agent.lease SET deadline_at = clock_timestamp() + make_interval(secs => %s),
                       epoch = %s, updated_at = now() WHERE id = 1 AND gate_open""", (max(0.0, remaining_s), epoch))
    write_gate_file(gate_file, gate_doc(epoch, deadline_unix))


def state(cfg):
    """Current fence state as seen by a fresh session: {'read_only': bool, 'sealed': bool, ...}."""
    with db.connect(cfg.pg_dsn, rw=False) as c:
        ro = c.execute("SELECT current_setting('default_transaction_read_only')").fetchone()[0] == "on"
    with db.connect(cfg.pg_dsn) as a:
        row = None
        try:
            row = a.execute("SELECT epoch, gate_open, closed_at, deadline_at FROM billie_agent.lease WHERE id = 1").fetchone()
        except Exception:
            row = None
        closed_at = row[2] if row else None
        remaining = _pre_fence_backends(a, cfg.fence_roles, closed_at, cfg.fence_all_nonsuper) if (ro and closed_at) else []
        overrides = _overrides(a)
        prepared = a.execute("SELECT count(*) FROM pg_prepared_xacts").fetchone()[0]
    sealed = bool(ro and closed_at is not None and row is not None and not row[1] and not remaining and not overrides
                  and prepared == 0)
    return {"read_only": ro, "sealed": sealed, "epoch": row[0] if row else None, "gate_open_row": row[1] if row else None,
            "closed_at": closed_at.isoformat() if closed_at else None, "closed_at_ts": closed_at, "pre_fence_backends": len(remaining),
            "overrides": overrides, "prepared": prepared}
