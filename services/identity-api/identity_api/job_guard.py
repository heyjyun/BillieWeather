"""Ownership guard for scheduled Identity jobs (mirror of lib/billie_job_guard.rb; see APP_CHANGES.md section 4).

Exactly one machine may run jobs. The Mac agent passes the ownership epoch it holds in BILLIE_JOB_EPOCH and either
a lease file (BILLIE_JOB_LEASE_FILE, local) or asks for the Neon fence (BILLIE_JOB_FENCE=1, cloud):

    {"epoch": 7, "writer": "local", "writable": true, "lease_expires_at": 1765300000}

The job runs only if the epoch matches, the lease is unexpired and writable, and the database accepts writes.
Required when BILLIE_DB_PROVIDER=local-production or any of those variables is set; it fails closed.
"""
from __future__ import annotations

import json
import os
import re
import stat
import time
from collections.abc import Mapping
from datetime import datetime

VARIABLES = ("BILLIE_JOB_EPOCH", "BILLIE_JOB_LEASE_FILE", "BILLIE_JOB_FENCE")


class Refused(RuntimeError):
    pass


def required(env: Mapping[str, str] | None = None) -> bool:
    env = os.environ if env is None else env
    return env.get("BILLIE_DB_PROVIDER") == "local-production" or (env.get("BILLIE_STANDBY_ROLE") or "").strip().lower() == "standby" or any((env.get(n) or "").strip() for n in VARIABLES)


def job_epoch(env: Mapping[str, str]) -> int:
    text = (env.get("BILLIE_JOB_EPOCH") or "").strip()
    if not re.fullmatch(r"\d{1,18}", text):
        raise Refused("BILLIE_JOB_EPOCH is missing or not a number")
    return int(text)


def _expiry(value) -> float | None:  # noqa: ANN001
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    if isinstance(value, str):
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
        except ValueError:
            return None
    return None


def verify_lease(path: str, epoch: int | None = None, now: float | None = None) -> dict:
    now = time.time() if now is None else now
    try:
        info = os.stat(path)
        if not stat.S_ISREG(info.st_mode):
            raise Refused("the lease file is not a regular file")
        if info.st_mode & 0o002:
            raise Refused("the lease file must not be writable by others")
        with open(path, encoding="utf-8") as handle:
            lease = json.loads(handle.read(4096))
    except OSError:
        raise Refused("the lease file cannot be read") from None
    except ValueError:
        raise Refused("the lease file is not valid JSON") from None
    if not isinstance(lease, dict):
        raise Refused("the lease file is malformed")
    if epoch is not None and lease.get("epoch") != epoch:
        raise Refused(f"the lease epoch is {lease.get('epoch')!r}, not {epoch}")
    if lease.get("writer") != "local":
        raise Refused("the lease writer is not local")
    if lease.get("writable") is not True:
        raise Refused("the write gate is closed")
    expires = _expiry(lease.get("lease_expires_at"))
    if expires is None or expires <= now:
        raise Refused("the lease has expired")
    return lease


def verify_fence(conn, epoch: int) -> None:  # noqa: ANN001
    row = conn.execute("SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1").fetchone()
    if not row or int(row["epoch"]) != epoch or row["writer"] != "cloud":
        raise Refused(f"the write fence does not say cloud owns epoch {epoch}")


def verify_writable(conn) -> None:  # noqa: ANN001
    row = conn.execute("SELECT pg_is_in_recovery() AS recovery, current_setting('transaction_read_only') AS ro").fetchone()
    if row["recovery"] or row["ro"] != "off":
        raise Refused("the database does not accept writes")


def check(db, env: Mapping[str, str] | None = None, now: float | None = None) -> int:  # noqa: ANN001
    """Whole check for a job process; `db` is identity_api.db.Database. Raises Refused."""
    env = os.environ if env is None else env
    epoch = job_epoch(env)
    path = (env.get("BILLIE_JOB_LEASE_FILE") or "").strip()
    fence = (env.get("BILLIE_JOB_FENCE") or "").strip().lower() in {"1", "true", "yes", "on"}
    if not path and not fence:
        raise Refused("set BILLIE_JOB_LEASE_FILE (local) or BILLIE_JOB_FENCE=1 (cloud)")
    if path and fence:
        raise Refused("BILLIE_JOB_LEASE_FILE and BILLIE_JOB_FENCE are mutually exclusive")
    if path:
        verify_lease(path, epoch, now)
    with db.pool.connection() as conn:
        if fence:
            verify_fence(conn, epoch)
        verify_writable(conn)
    return epoch
