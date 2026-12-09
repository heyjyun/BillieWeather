"""Scheduled Production jobs, run only while this Mac owns writes (FAILOVER_PROTOCOL.md section 9).

Schedules mirror the Cloud Scheduler triggers (INVENTORY.md section 2, UTC): fx hourly at :07, identity-retention
hourly at :23, privacy-retention daily at 09:41. A job starts only while the write gate is open with a valid lease
and at least BILLIE_JOB_MIN_LEASE_S left; it is terminated as soon as the gate closes or the epoch changes. At most
one run per period (idempotency key = the period), at most three attempts per period.

Environment contract for job processes (APP_CHANGES.md did not exist when this was written; this is the
definition):
  BILLIE_JOB_EPOCH         lease epoch the job was started under (store it in the job's claim row)
  BILLIE_JOB_NAME          fx | identity-retention | privacy-retention
  BILLIE_JOB_PERIOD        idempotency key, e.g. 2026-12-09T14 (hourly) or 2026-12-09 (daily)
  BILLIE_JOB_LEASE_FILE    $BASE/state/job-lease.json (signed, see below)
  BILLIE_JOB_DEADLINE_UNIX wall-clock estimate of the lease deadline at start
Inside a write transaction a job calls `SELECT billie_agent.assert_write_epoch(<epoch>)` before COMMIT; it raises
(SQLSTATE 25006) if the gate closed, the epoch changed or the recorded deadline passed. The database fence makes any
write after the lease fails anyway; the check makes the failure explicit and early.

Job lease file (D4, APP_CHANGES.md section 4): `state/job-lease.json`, written by this agent (user _billiepg), mode 0644 so
_billieprod can read but not change it. Atomic (temp file + fsync + rename + directory fsync). Content:
  {"v":1, "epoch":7, "writer":"local", "writable":true, "issued_ms":..., "valid_until_ms":..., "lease_expires_at":<s>,
   "reason":"", "sig":"hmac-sha256:<hex>" | "sha256:<hex>"}
valid_until = wall clock now + (monotonic lease remaining - fence lead - BILLIE_JOB_LEASE_MARGIN_S), so a wall-clock step
cannot extend the lease beyond what the monotonic deadline allows; readers also refuse a file issued in the future
(clock skew), older than BILLIE_JOB_LEASE_MAX_AGE_S, or with an implausibly long validity. sig covers
"BILLIE-JOB-LEASE-V1\nepoch\nwriter\nwritable\nvalid_until_ms\nissued_ms"; HMAC-SHA256 with the job lease key
(BILLIE_JOB_LEASE_KEY or the file secrets/job-lease-key, 32+ bytes) when a key exists, else a plain sha256 integrity field.
Hook for the agent loop: JobRunner.tick() republishes every ~2 s (scheduler thread); JobRunner.sync_lease(force=True)
should also be called right after every successful heartbeat, and JobRunner.revoke_lease(reason) the moment the lease
is lost or the fence closes (closing writes a signed writable:false document; the file is never deleted).
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import signal
import subprocess
import tempfile
import time

from . import util

SCHEDULES = {
    "fx": ("hourly", 7),
    "identity-retention": ("hourly", 23),
    "privacy-retention": ("daily", (9, 41)),
    "command-retention": ("daily", (4, 41)),
    "insight-outcomes": ("hourly", 17),
    "receivables-sweep": ("daily", (5, 23)),
}
MAX_ATTEMPTS = 3
RETRY_S = 600


LEASE_FILE = "job-lease.json"
LEASE_VERSION = 1
LEASE_MARGIN_S = 5.0        # subtracted from the monotonic remaining time before it becomes a wall-clock expiry
LEASE_MAX_S = 600.0         # never publish a lease valid for longer than this
LEASE_REFRESH_S = 2.0


def lease_key(cfg):
    """The shared job lease key (bytes) or None. Environment first, then secrets/job-lease-key. Never logged."""
    key = os.environ.get("BILLIE_JOB_LEASE_KEY", "").strip()
    if not key:
        path = os.environ.get("BILLIE_JOB_LEASE_KEY_FILE") or str(cfg.base / "secrets" / "job-lease-key")
        try:
            with open(path) as fh:
                key = fh.read().strip()
        except OSError:
            key = ""
    return key.encode() if key else None


def lease_payload(epoch, writer, writable, valid_until_ms, issued_ms):
    return ("BILLIE-JOB-LEASE-V1\n%d\n%s\n%s\n%d\n%d" % (
        epoch, writer, "true" if writable else "false", valid_until_ms, issued_ms)).encode()


def lease_signature(payload, key):
    if key:
        return "hmac-sha256:" + hmac.new(key, payload, hashlib.sha256).hexdigest()
    return "sha256:" + hashlib.sha256(payload).hexdigest()


def lease_doc(epoch, writable, valid_until_ms, issued_ms, key, reason=""):
    writer = "local" if writable else "none"
    return {"v": LEASE_VERSION, "epoch": int(epoch), "writer": writer, "writable": bool(writable),
            "issued_ms": int(issued_ms), "valid_until_ms": int(valid_until_ms),
            "lease_expires_at": int(valid_until_ms // 1000), "reason": reason,
            "sig": lease_signature(lease_payload(int(epoch), writer, writable, int(valid_until_ms), int(issued_ms)), key)}


def write_lease_file(path, doc):
    """Atomic: temp file in the same directory, fsync, rename, fsync the directory. Mode 0644."""
    d = os.path.dirname(str(path)) or "."
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".job-lease.", dir=d)
    try:
        with os.fdopen(fd, "w") as fh:
            json.dump(doc, fh, sort_keys=True)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp, 0o644)
        os.replace(tmp, str(path))
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    try:
        dfd = os.open(d, os.O_RDONLY)
        try:
            os.fsync(dfd)
        finally:
            os.close(dfd)
    except OSError:
        pass


def period(name, now):
    """(period_key, due) for job `name` at unix time `now` (UTC)."""
    kind, at = SCHEDULES[name]
    t = time.gmtime(now)
    if kind == "hourly":
        return time.strftime("%Y-%m-%dT%H", t), t.tm_min >= at
    return time.strftime("%Y-%m-%d", t), (t.tm_hour, t.tm_min) >= at


class JobRunner:
    def __init__(self, cfg, notifier, log, job_cmd, gate, clock=time.time):
        """job_cmd(name) -> argv. gate() -> (open: bool, epoch: int, remaining_s: float)."""
        self.cfg, self.notify, self.log, self.job_cmd, self.gate, self.clock = cfg, notifier, log, job_cmd, gate, clock
        self.path = cfg.state / "jobs.json"
        self.s = util.read_json(self.path, {}) or {}
        self.proc = None
        self.cur = None          # (name, period, epoch, started)
        self.term_at = None
        self.lease_path = cfg.state / LEASE_FILE
        self._lease_sig = None   # (epoch, writable) last published
        self._lease_at = 0.0     # monotonic time of the last write

    def save(self):
        util.write_json(self.path, self.s)

    # ------------------------------------------------------------ job lease file (D4)
    def sync_lease(self, now=None, force=False):
        """Publish the lease file from the gate: open -> signed writable lease, else a signed closed document.
        Called by tick() and, for immediacy, by the agent after every successful heartbeat. Never raises; if the file
        cannot be written the previous (time-limited) lease simply runs out."""
        try:
            is_open, epoch, remaining = self.gate()
            if not is_open or not epoch:
                return self.revoke_lease("gate closed", epoch=epoch)
            mono = time.monotonic()
            sig = (int(epoch), True)
            if not force and sig == self._lease_sig and mono - self._lease_at < LEASE_REFRESH_S:
                return False
            wall = self.clock() if now is None else now
            try:
                margin = float(os.environ.get("BILLIE_JOB_LEASE_MARGIN_S", LEASE_MARGIN_S))
            except ValueError:
                margin = LEASE_MARGIN_S
            valid = wall + max(0.0, min(float(remaining) - margin, LEASE_MAX_S))
            doc = lease_doc(epoch, valid > wall, int(valid * 1000), int(wall * 1000), lease_key(self.cfg))
            write_lease_file(self.lease_path, doc)
            self._lease_sig, self._lease_at = sig, mono
            return True
        except Exception as e:  # noqa: BLE001
            self.log("job-lease-error", error="%s: %s" % (type(e).__name__, str(e)[:200]))
            return False

    def revoke_lease(self, reason, epoch=None, now=None):
        """Invalidate the lease file at once (lost lease, fenced, agent stopping). Idempotent."""
        try:
            sig = (int(epoch or 0), False)
            if sig == self._lease_sig and self.lease_path.exists():
                return False
            wall = self.clock() if now is None else now
            doc = lease_doc(int(epoch or 0), False, int(wall * 1000), int(wall * 1000), lease_key(self.cfg), reason)
            write_lease_file(self.lease_path, doc)
            self._lease_sig, self._lease_at = sig, time.monotonic()
            return True
        except Exception as e:  # noqa: BLE001
            self.log("job-lease-error", error="%s: %s" % (type(e).__name__, str(e)[:200]))
            return False

    def running(self):
        return self.proc is not None and self.proc.poll() is None

    def stop(self, reason):
        if reason == "agent stopping":
            self.revoke_lease(reason)
        if self.running():
            self.log("job-terminate", job=self.cur[0], reason=reason)
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
            except OSError:
                self.proc.terminate()
            self.term_at = self.term_at or time.time()

    def tick(self, blocked=False, now=None):
        now = self.clock() if now is None else now
        self.sync_lease(now)
        is_open, epoch, remaining = self.gate()
        if self.proc is not None:
            if self.proc.poll() is None:
                if not is_open or epoch != self.cur[2] or blocked:
                    self.stop("gate closed" if not is_open else ("epoch changed" if epoch != self.cur[2] else "blocked"))
                    if self.term_at and time.time() - self.term_at > 30:
                        try:
                            os.killpg(self.proc.pid, signal.SIGKILL)
                        except OSError:
                            self.proc.kill()
                return
            self._finish(now)
        if blocked or not self.cfg.jobs_enabled or not is_open or remaining < self.cfg.job_min_lease_s:
            return
        for name in self.cfg.jobs:
            if name not in SCHEDULES:
                continue
            key, due = period(name, now)
            js = self.s.setdefault(name, {})
            if not due or js.get("done") == key:
                continue
            if js.get("period") != key:
                js.update(period=key, attempts=0, next_try=0)
            if js["attempts"] >= MAX_ATTEMPTS or now < js.get("next_try", 0):
                continue
            self._start(name, key, epoch, remaining, now)
            return

    def _start(self, name, key, epoch, remaining, now):
        env = dict(os.environ, BILLIE_JOB_EPOCH=str(epoch), BILLIE_JOB_NAME=name, BILLIE_JOB_PERIOD=key,
                   BILLIE_JOB_LEASE_FILE=str(self.lease_path),
                   BILLIE_JOB_DEADLINE_UNIX="%.3f" % (time.time() + remaining))
        self.cfg.logs.mkdir(parents=True, exist_ok=True)
        with open(str(self.cfg.logs / ("job-%s.log" % name)), "a") as fh:
            self.proc = subprocess.Popen(self.job_cmd(name), env=env, stdout=fh, stderr=subprocess.STDOUT,
                                         start_new_session=True)
        self.cur = (name, key, epoch, now)
        self.term_at = None
        js = self.s[name]
        js["attempts"] = js.get("attempts", 0) + 1
        self.log("job-start", job=name, period=key, epoch=epoch)
        self.save()

    def _finish(self, now):
        rc = self.proc.returncode
        name, key, epoch, started = self.cur
        self.proc, self.cur = None, None
        js = self.s.setdefault(name, {})
        js["last_rc"], js["last_run"], js["last_epoch"] = rc, util.iso(now), epoch
        if rc == 0 and not self.term_at:
            js["done"] = key
        else:
            js["next_try"] = now + RETRY_S
            if js.get("attempts", 0) >= MAX_ATTEMPTS:
                self.notify.notify("job-failed", "job %s failed %d times for %s" % (name, MAX_ATTEMPTS, key), "error",
                                   key="%s:%s" % (name, key))
        self.term_at = None
        self.log("job-done", job=name, period=key, rc=rc, seconds=round(now - started, 1))
        self.save()
