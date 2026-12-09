"""Neon standby sync scheduler, Neon Free budget estimate and replication-slot monitoring.

* neon_sync.py run-once every BILLIE_SYNC_INTERVAL (1800 s), only while the coordinator says mode=normal,
  writer=local and this Mac holds a valid lease (lead security review: never in failover-readonly/-write/failback).
* Budget: compute seconds = wall time of each sync session + the 5-minute autosuspend tail (overlapping tails are
  counted once), times the endpoint's CU, against 100 CU-h/month; egress is a fixed per-session estimate against
  5 GB/month. When the used or projected month share exceeds 70 %, the interval doubles (up to 6 h) and the owner is
  notified; it halves again once below 50 %. Nothing ever upgrades the Neon plan.
* `verify` once a day (first session at or after BILLIE_SYNC_VERIFY_HOUR, local time), in the same session as a
  run-once so Neon is woken only once.
* Slot: notify when wal_status != 'reserved', at 50 % / 80 % of max_slot_wal_keep_size, on growing lag; on 'lost'
  mark the standby stale (re-initialisation under a write freeze is required; no data is dropped automatically) and
  stop syncing. Schema drift (exit 4) is notified immediately, because WAL accumulates until the slot is lost.
"""
from __future__ import annotations

import calendar
import datetime
import json
import os
import subprocess
import sys
import time

from . import db, util

EGRESS_PER_RUN = 256 * 1024          # estimate: fingerprint + state queries
EGRESS_PER_VERIFY = 2 * 2**20        # estimate: per-table digests


def month_key(t):
    return datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m")


def month_bounds(t):
    d = datetime.datetime.fromtimestamp(t, datetime.timezone.utc)
    start = datetime.datetime(d.year, d.month, 1, tzinfo=datetime.timezone.utc)
    days = calendar.monthrange(d.year, d.month)[1]
    return start.timestamp(), start.timestamp() + days * 86400


class NeonBudget:
    def __init__(self, path, cu=0.25, cu_hours=100.0, egress_bytes=5 * 2**30, tail_s=300):
        self.path, self.cu, self.cu_hours, self.egress_cap, self.tail = path, cu, cu_hours, egress_bytes, tail_s
        self.s = util.read_json(path, {}) or {}

    def _roll(self, now):
        if self.s.get("month") != month_key(now):
            self.s = {"month": month_key(now), "compute_s": 0.0, "egress_bytes": 0, "sessions": 0, "billed_until": 0.0}

    def add_session(self, start, end, egress_bytes):
        self._roll(end)
        billed_until = float(self.s.get("billed_until", 0.0))
        stop = end + self.tail
        begin = max(start, billed_until)
        self.s["compute_s"] = float(self.s.get("compute_s", 0.0)) + max(0.0, stop - begin)
        self.s["billed_until"] = max(billed_until, stop)
        self.s["egress_bytes"] = int(self.s.get("egress_bytes", 0)) + int(egress_bytes)
        self.s["sessions"] = int(self.s.get("sessions", 0)) + 1
        util.write_json(self.path, self.s)

    def cu_hours_used(self):
        return float(self.s.get("compute_s", 0.0)) / 3600.0 * self.cu

    def fractions(self, now, interval_s):
        """(used share, projected end-of-month share) of the tighter of the CU-hour and egress allowances."""
        self._roll(now)
        _, end = month_bounds(now)
        sessions = max(1, int(self.s.get("sessions", 0)))
        per_session_s = float(self.s.get("compute_s", 0.0)) / sessions if self.s.get("sessions") else self.tail + 30
        per_session_e = float(self.s.get("egress_bytes", 0)) / sessions if self.s.get("sessions") else EGRESS_PER_RUN
        remaining_sessions = max(0.0, end - now) / max(1, interval_s)
        cu_used = self.cu_hours_used() / self.cu_hours
        eg_used = float(self.s.get("egress_bytes", 0)) / self.egress_cap
        cu_proj = cu_used + remaining_sessions * min(per_session_s, interval_s) / 3600.0 * self.cu / self.cu_hours
        eg_proj = eg_used + remaining_sessions * per_session_e / self.egress_cap
        return max(cu_used, eg_used), max(cu_proj, eg_proj)


def next_interval(current, base, cap, used, projected, backoff=0.70):
    """Adaptive interval: double while above the back-off share, halve (not below base) once well below."""
    share = max(used, projected)
    if share > backoff:
        return min(cap, max(base, current) * 2), "backoff"
    if share < backoff - 0.2 and current > base:
        return max(base, current // 2), "recover"
    return current, "steady"


def slot_findings(info, lag_warn_bytes=512 * 2**20):
    """[(kind, severity, message, key)] for a slot_info() result."""
    out = []
    if info is None:
        return [("sync-slot-missing", "error", "replication slot for the Neon standby is missing", "missing")]
    ws = info.get("wal_status")
    if ws == "lost":
        out.append(("standby-stale", "critical", "replication slot WAL was removed (wal_status=lost); the Neon standby "
                    "is stale and must be re-initialised under a write freeze", "lost"))
    elif ws and ws != "reserved":
        out.append(("sync-slot-wal", "error" if ws == "unreserved" else "warning",
                    "replication slot wal_status=%s (WAL beyond max_wal_size is retained for the standby)" % ws, ws))
    keep = info.get("max_slot_wal_keep_bytes")
    ret = info.get("retained_bytes") or 0
    if keep:
        share = ret / float(keep)
        if share >= 0.8:
            out.append(("sync-slot-retention", "error", "slot retains %.0f%% of max_slot_wal_keep_size" % (share * 100), "80"))
        elif share >= 0.5:
            out.append(("sync-slot-retention", "warning", "slot retains %.0f%% of max_slot_wal_keep_size" % (share * 100), "50"))
    elif ret >= lag_warn_bytes:
        out.append(("sync-slot-retention", "warning", "slot retains %d MB of WAL" % (ret // 2**20), "abs"))
    return out


# ---------------------------------------------------------------- the sync session (runs as a child process)
def session(cfg, verify=False, py=None):
    """Pre-check Neon, run neon_sync run-once (and verify), print one JSON summary line. Exit code = run-once's."""
    import psycopg
    started = time.time()
    out = {"started": util.iso(started)}
    script = str(cfg.lp_dir / "sync" / "neon_sync.py")
    env = dict(os.environ, BILLIE_SYNC_SOURCE_URL=cfg.sync_source_url or cfg.pg_dsn,
               BILLIE_SYNC_TARGET_URL=cfg.sync_target_url, BILLIE_SYNC_SLOT=cfg.sync_slot,
               BILLIE_SYNC_PUBLICATION=cfg.sync_publication,
               PGOPTIONS="-c default_transaction_read_only=off")
    py = py or sys.executable
    try:
        with psycopg.connect(cfg.sync_target_url, connect_timeout=20, autocommit=True) as t:
            fence_row = None
            if t.execute("SELECT to_regclass('billie_release.write_fence')").fetchone()[0]:
                fence_row = t.execute("SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1").fetchone()
            out["neon_fence"] = {"epoch": fence_row[0], "writer": fence_row[1]} if fence_row else None
            ver = None
            if t.execute("SELECT to_regclass('public.schema_migrations')").fetchone()[0]:
                ver = t.execute("SELECT max(version) FROM public.schema_migrations").fetchone()[0]
            out["neon_schema_version"] = ver
    except Exception as e:
        out.update(ok=False, error="neon_unreachable", detail=type(e).__name__, seconds=round(time.time() - started, 3))
        print(json.dumps(out))
        return 7
    if out["neon_fence"] and out["neon_fence"]["writer"] == "cloud":
        out.update(ok=False, error="neon_fenced_cloud", seconds=round(time.time() - started, 3))
        print(json.dumps(out))
        return 6

    def neon_sync(*args):
        p = subprocess.run([py, script] + list(args), env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           universal_newlines=True, timeout=cfg.sync_timeout_s)
        lines = [l for l in p.stdout.strip().splitlines() if l.startswith("{")]
        try:
            res = json.loads(lines[-1]) if lines else {}
        except ValueError:
            res = {}
        res["rc"] = p.returncode
        if p.returncode not in (0, 4, 5):
            res["stderr_tail"] = p.stderr.strip()[-300:].replace(cfg.sync_target_url or "\0", "<target>")
        return res

    r = neon_sync("run-once")
    out["run_once"] = r
    if verify and r["rc"] == 0:
        v = neon_sync("verify")
        if v["rc"] == 5:   # local writes between run-once and verify can cause a false mismatch: retry once
            out["run_once_retry"] = neon_sync("run-once")
            v = neon_sync("verify")
        out["verify"] = v
    out["ok"] = r["rc"] == 0 and (not verify or out.get("verify", {}).get("rc") == 0)
    out["seconds"] = round(time.time() - started, 3)
    print(json.dumps(out, default=str))
    return r["rc"]


class SyncScheduler:
    """Driven by the agent's main loop (tick every second). Runs sessions as child processes and polls them."""

    def __init__(self, cfg, notifier, log, allowed, session_cmd, clock=time.time):
        self.cfg, self.notify, self.log, self.allowed, self.session_cmd, self.clock = \
            cfg, notifier, log, allowed, session_cmd, clock
        self.path = cfg.state / "sync.json"
        self.s = util.read_json(self.path, {}) or {}
        self.s.setdefault("interval_s", cfg.sync_interval_s)
        self.budget = NeonBudget(cfg.state / "neon-budget.json", cfg.neon_cu, cfg.neon_cu_hours_month,
                                 cfg.neon_egress_bytes_month, cfg.neon_autosuspend_s)
        self.proc = None
        self.proc_started = 0.0
        self.proc_verify = False
        self.next_slot_check = 0.0

    def save(self):
        util.write_json(self.path, self.s)

    @property
    def stale(self):
        return bool(self.s.get("standby_stale"))

    def schema_ok(self):
        """standby_schema_ok for the heartbeat (FAILOVER_PROTOCOL.md 7.7): the last run-once found the Neon schema
        fingerprint equal to local, Neon's schema_migrations matches the Cloud Run release recorded in
        state/standby-release.json, and the standby is not stale."""
        if self.stale or self.s.get("last_rc") != 0:
            return False
        rel = util.read_json(self.cfg.standby_release_file, None)
        want = (rel or {}).get("schema_migrations_version")
        have = self.s.get("neon_schema_version")
        return bool(want) and have is not None and str(want) == str(have)

    def running(self):
        return self.proc is not None and self.proc.poll() is None

    def kill(self):
        if self.running():
            self.proc.terminate()

    def _verify_due(self, now):
        lt = time.localtime(now)
        today = time.strftime("%Y-%m-%d", lt)
        return lt.tm_hour >= self.cfg.verify_hour and self.s.get("last_verify_day") != today

    def tick(self, now=None):
        now = self.clock() if now is None else now
        if self.proc is not None:
            if self.proc.poll() is None:
                if now - self.proc_started > self.cfg.sync_timeout_s + 120:
                    self.proc.kill()
                return
            self._finish(now)
        if now >= self.next_slot_check:
            self.next_slot_check = now + 60
            self.check_slot()
        if not self.cfg.sync_target_url:
            self.s["status"] = "unconfigured"
            return
        if self.stale:
            self.s["status"] = "stale"
            return
        ok, why = self.allowed()
        if not ok:
            if self.s.get("status") != "paused:" + why:
                self.s["status"] = "paused:" + why
                self.log("sync-paused", reason=why)
                self.save()
            return
        due = float(self.s.get("next_due", 0))
        if now < due:
            self.s["status"] = "idle"
            return
        self.proc_verify = self._verify_due(now)
        cmd = list(self.session_cmd) + (["--verify"] if self.proc_verify else [])
        self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
        self.proc_started = now
        self.s["status"] = "running"
        self.log("sync-start", verify=self.proc_verify)

    def _finish(self, now):
        out, err = self.proc.communicate()
        rc = self.proc.returncode
        self.proc = None
        lines = [l for l in (out or "").strip().splitlines() if l.startswith("{")]
        try:
            res = json.loads(lines[-1]) if lines else {}
        except ValueError:
            res = {}
        self.s["last_rc"] = rc
        self.s["last_run"] = util.iso(now)
        self.s["last_result"] = {k: res.get(k) for k in ("ok", "error", "seconds", "neon_fence")}
        if "neon_schema_version" in res:
            self.s["neon_schema_version"] = res["neon_schema_version"]
        ro = res.get("run_once") or {}
        if rc == 0:
            self.s["last_success"] = util.iso(now)
            self.s["last_success_unix"] = now
            if ro.get("applied_lsn"):
                self.s["applied_lsn"] = ro["applied_lsn"]
        if res.get("error") != "neon_unreachable":
            egress = EGRESS_PER_RUN + (EGRESS_PER_VERIFY if self.proc_verify else 0)
            self.budget.add_session(self.proc_started, now, egress)
        if rc == 4:
            self.notify.notify("sync-schema-drift", "Neon standby schema differs from local Production; the applier "
                               "stopped and WAL accumulates in the slot until it is fixed",
                               "critical", key="drift", tables=(ro.get("tables") or [])[:20])
        elif rc == 6:
            self.notify.notify("sync-neon-fenced", "Neon write fence says writer=cloud; the applier did not run",
                               "critical", key="fenced")
        elif rc == 7:
            self.notify.notify("sync-recopy-needed", "Neon applier found a row missing on the standby (exit 7); the "
                               "standby needs a re-copy under a write freeze", "critical", key="7")
        elif rc == 8:
            self.notify.notify("sync-lsn-regress", "Neon applier refused to move applied_lsn backwards (exit 8)",
                               "critical", key="8")
        elif rc != 0:
            self.notify.notify("sync-failed", "Neon sync session failed (rc %s, %s)" % (rc, res.get("error") or ro.get("error")),
                               "warning", key=str(rc))
        if self.proc_verify and rc == 0:
            v = res.get("verify") or {}
            if v.get("rc") == 0:
                self.s["last_verify_day"] = time.strftime("%Y-%m-%d", time.localtime(now))
                self.s["last_verify"] = {"ok": True, "tables": v.get("tables"), "rows": v.get("rows"), "at": util.iso(now)}
            else:
                self.s["last_verify"] = {"ok": False, "mismatched": (v.get("mismatched") or [])[:20], "at": util.iso(now)}
                self.s["last_verify_day"] = time.strftime("%Y-%m-%d", time.localtime(now))
                self.notify.notify("sync-verify-mismatch", "Neon standby verify found mismatched tables", "error",
                                   key="verify", tables=(v.get("mismatched") or [])[:20])
        used, proj = self.budget.fractions(now, self.s["interval_s"])
        new, why = next_interval(int(self.s["interval_s"]), self.cfg.sync_interval_s, self.cfg.sync_max_interval_s,
                                 used, proj, self.cfg.neon_budget_backoff)
        if new != self.s["interval_s"]:
            self.notify.notify("neon-budget", "Neon Free allowance at %.0f%% used / %.0f%% projected: sync interval %s -> %s s"
                               % (used * 100, proj * 100, self.s["interval_s"], new),
                               "warning" if why == "backoff" else "info", key="%s:%s" % (why, new))
            self.s["interval_s"] = new
        self.s["budget"] = {"cu_hours": round(self.budget.cu_hours_used(), 3), "used": round(used, 4),
                            "projected": round(proj, 4), "egress_bytes": self.budget.s.get("egress_bytes")}
        retry = min(300, self.s["interval_s"]) if rc not in (0, 4) else self.s["interval_s"]
        self.s["next_due"] = now + retry
        last_ok = float(self.s.get("last_success_unix") or 0)
        if last_ok and now - last_ok > 3 * self.s["interval_s"]:
            self.notify.notify("sync-lag", "Neon standby last synced %d min ago" % ((now - last_ok) // 60), "warning", key="age")
        self.log("sync-done", rc=rc, seconds=res.get("seconds"), applied_lsn=self.s.get("applied_lsn"),
                 interval_s=self.s["interval_s"])
        self.save()

    def check_slot(self):
        try:
            with db.connect(self.cfg.pg_dsn) as c:
                info = db.slot_info(c, self.cfg.sync_slot)
        except Exception as e:
            self.log("slot-check-failed", error=type(e).__name__)
            return None
        if info is None and not self.cfg.sync_target_url:
            return None     # sync not set up yet
        self.s["slot"] = info
        for kind, sev, msg, key in slot_findings(info):
            self.notify.notify(kind, msg, sev, key=key)
            if kind == "standby-stale" and not self.stale:
                self.s["standby_stale"] = True
                self.s["stale_since"] = util.iso()
                self.log("standby-stale")
        self.save()
        return info
