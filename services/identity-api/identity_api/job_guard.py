"""Ownership guard for scheduled Identity jobs (mirror of lib/billie_job_guard.rb; see APP_CHANGES.md section 4).

Exactly one machine may run jobs. The Mac agent passes the ownership epoch it holds in BILLIE_JOB_EPOCH and either
a lease file (BILLIE_JOB_LEASE_FILE, local) or asks for the Neon fence (BILLIE_JOB_FENCE=1, cloud).

The local lease file is written by the agent (ops/local-production/agent/billie_agent/jobs.py) as signed JSON:

    {"v": 1, "epoch": 7, "writer": "local", "writable": true, "issued_ms": ..., "valid_until_ms": ...,
     "sig": "hmac-sha256:<hex>"}

sig = HMAC-SHA256(key, "BILLIE-JOB-LEASE-V1\n<epoch>\n<writer>\n<true|false>\n<valid_until_ms>\n<issued_ms>") with the key
in BILLIE_JOB_LEASE_KEY or the file BILLIE_JOB_LEASE_KEY_FILE; without a key only a "sha256:" integrity field is
accepted (detects corruption, not a deliberate writer). A job runs only if the signature verifies, the epoch matches,
the lease is unexpired and writable, the file was not issued in the future (clock skew), is not older than
BILLIE_JOB_LEASE_MAX_AGE_S (60) and does not claim more than BILLIE_JOB_LEASE_MAX_VALID_S (900). It is re-checked
before every commit and external side effect once enforce() is on. Required when BILLIE_DB_PROVIDER=local-production,
BILLIE_STANDBY_ROLE=standby or any BILLIE_JOB_* variable is set; it fails closed.
Long-running services (run-service) set BILLIE_JOB_EPOCH_MODE=min: the lease epoch must be >= BILLIE_JOB_EPOCH.
Cloud Run jobs (BILLIE_JOB_FENCE=1) that are refused exit 0 without side effects (refused_exit_code()).
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import stat
import time
from collections.abc import Mapping
from contextvars import ContextVar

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


ENFORCE: ContextVar[Mapping[str, str] | None] = ContextVar("billie_job_guard_enforce", default=None)
_PROCESS_ENFORCE: list = []   # process-wide enforcement (a job process); a ContextVar covers one request/thread


def _float_env(env: Mapping[str, str], name: str, default: float) -> float:
    try:
        return float((env.get(name) or "").strip() or default)
    except ValueError:
        return default


def lease_key(env: Mapping[str, str]) -> bytes | None:
    key = (env.get("BILLIE_JOB_LEASE_KEY") or "").strip()
    if not key and env.get("BILLIE_JOB_LEASE_KEY_FILE"):
        try:
            with open(env["BILLIE_JOB_LEASE_KEY_FILE"], encoding="utf-8") as handle:
                key = handle.read().strip()
        except OSError:
            raise Refused("the job lease key file cannot be read") from None
    return key.encode() if key else None


def lease_payload(epoch: int, writer: str, writable: bool, valid_until_ms: int, issued_ms: int) -> bytes:
    return f"BILLIE-JOB-LEASE-V1\n{epoch}\n{writer}\n{'true' if writable else 'false'}\n{valid_until_ms}\n{issued_ms}".encode()


def _int(value) -> int | None:  # noqa: ANN001
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def verify_lease(path: str, epoch: int | None = None, now: float | None = None, env: Mapping[str, str] | None = None) -> dict:
    """Raises Refused unless the lease file says this machine owns writes. `epoch` None: any epoch."""
    env = os.environ if env is None else env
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
    lease_epoch, valid_ms, issued_ms = _int(lease.get("epoch")), _int(lease.get("valid_until_ms")), _int(lease.get("issued_ms"))
    writer, sig = lease.get("writer"), lease.get("sig")
    if None in (lease_epoch, valid_ms, issued_ms) or not isinstance(writer, str) or not isinstance(sig, str) or not isinstance(lease.get("writable"), bool):
        raise Refused("the lease file is malformed")
    payload = lease_payload(lease_epoch, writer, lease["writable"], valid_ms, issued_ms)
    key = lease_key(env)
    expected = ("hmac-sha256:" + hmac.new(key, payload, hashlib.sha256).hexdigest()) if key else ("sha256:" + hashlib.sha256(payload).hexdigest())
    if not hmac.compare_digest(sig.encode(), expected.encode()):
        raise Refused("the lease file signature is invalid")
    if epoch is not None:
        if (env.get("BILLIE_JOB_EPOCH_MODE") or "").strip().lower() == "min":
            if lease_epoch < epoch:
                raise Refused(f"the lease epoch is {lease_epoch}, older than {epoch}")
        elif lease_epoch != epoch:
            raise Refused(f"the lease epoch is {lease_epoch}, not {epoch}")
    if writer != "local":
        raise Refused("the lease writer is not local")
    if lease["writable"] is not True:
        raise Refused("the write gate is closed")
    now_ms = now * 1000
    if issued_ms > now_ms + _float_env(env, "BILLIE_JOB_LEASE_SKEW_S", 5.0) * 1000:
        raise Refused("the lease was issued in the future (clock skew)")
    if now_ms - issued_ms > _float_env(env, "BILLIE_JOB_LEASE_MAX_AGE_S", 60.0) * 1000:
        raise Refused("the lease file is stale (the agent has stopped refreshing it)")
    if valid_ms - issued_ms > _float_env(env, "BILLIE_JOB_LEASE_MAX_VALID_S", 900.0) * 1000:
        raise Refused("the lease claims an implausibly long validity")
    if valid_ms <= now_ms:
        raise Refused("the lease has expired")
    return lease


def verify_fence(conn, epoch: int) -> None:  # noqa: ANN001
    row = conn.execute("SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1 FOR SHARE").fetchone()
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
        verify_lease(path, epoch, now, env)
    with db.pool.connection() as conn:
        if fence:
            verify_fence(conn, epoch)
        verify_writable(conn)
    return epoch


def refused_exit_code(env: Mapping[str, str] | None = None) -> int:
    """Exit status of a refused job: 0 for Cloud Run (fence mode: nothing to do, no retry), 3 for a local job."""
    env = os.environ if env is None else env
    return 0 if (env.get("BILLIE_JOB_FENCE") or "").strip().lower() in {"1", "true", "yes", "on"} else 3


def enforce(env: Mapping[str, str] | None = None, process: bool = True) -> None:
    """From now on every commit and external side effect re-checks the lease (see still_owner)."""
    env = dict(os.environ if env is None else env)
    if process:
        _PROCESS_ENFORCE[:] = [env]
    else:
        ENFORCE.set(env)


def stop_enforcing() -> None:
    _PROCESS_ENFORCE.clear()
    ENFORCE.set(None)


def enforcing() -> Mapping[str, str] | None:
    return ENFORCE.get() or (_PROCESS_ENFORCE[0] if _PROCESS_ENFORCE else None)


def still_owner(env: Mapping[str, str] | None = None, now: float | None = None) -> bool:
    """Lease check without a database round trip (local mode); Cloud fence mode is checked in the transaction."""
    env = os.environ if env is None else env
    path = (env.get("BILLIE_JOB_LEASE_FILE") or "").strip()
    if path:
        verify_lease(path, job_epoch(env), now, env)
    return True


def pre_commit(conn=None, now: float | None = None) -> None:  # noqa: ANN001
    """Called by Database.transaction() just before COMMIT when enforcing: raises Refused (rolling back) if the
    lease is gone; in fence mode the transaction already holds FOR SHARE on the fence row from its start."""
    env = enforcing()
    if env is not None:
        still_owner(env, now)


def guard_side_effect(kind: str, now: float | None = None) -> None:
    """Call right before an external side effect (e-mail, provider call). Raises Refused when enforcing and the
    lease no longer holds."""
    env = enforcing()
    if env is not None:
        try:
            still_owner(env, now)
        except Refused as error:
            raise Refused(f"{kind} refused: {error}") from None


def begin_check(conn) -> None:  # noqa: ANN001
    """First statement of a transaction when enforcing in Cloud fence mode: the fence row is read FOR SHARE, so the
    Mac's epoch bump waits for this transaction and every later one aborts."""
    env = enforcing()
    if env is not None and (env.get("BILLIE_JOB_FENCE") or "").strip().lower() in {"1", "true", "yes", "on"}:
        verify_fence(conn, job_epoch(env))
