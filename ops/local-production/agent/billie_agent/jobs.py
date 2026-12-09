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
  BILLIE_JOB_LEASE_FILE    $BASE/state/write-gate.json ({open, epoch, deadline_unix})
  BILLIE_JOB_DEADLINE_UNIX wall-clock estimate of the lease deadline at start
Inside a write transaction a job calls `SELECT billie_agent.assert_write_epoch(<epoch>)` before COMMIT; it raises
(SQLSTATE 25006) if the gate closed, the epoch changed or the recorded deadline passed. The database fence makes any
write after the lease fails anyway; the check makes the failure explicit and early.
"""
from __future__ import annotations

import os
import signal
import subprocess
import time

from . import util

SCHEDULES = {
    "fx": ("hourly", 7),
    "identity-retention": ("hourly", 23),
    "privacy-retention": ("daily", (9, 41)),
}
MAX_ATTEMPTS = 3
RETRY_S = 600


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

    def save(self):
        util.write_json(self.path, self.s)

    def running(self):
        return self.proc is not None and self.proc.poll() is None

    def stop(self, reason):
        if self.running():
            self.log("job-terminate", job=self.cur[0], reason=reason)
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
            except OSError:
                self.proc.terminate()
            self.term_at = self.term_at or time.time()

    def tick(self, blocked=False, now=None):
        now = self.clock() if now is None else now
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
                   BILLIE_JOB_LEASE_FILE=str(self.cfg.state / "write-gate.json"),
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
