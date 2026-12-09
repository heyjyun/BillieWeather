"""Resource monitoring and the daily backup schedule."""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

from . import db, util


def _sysctl(name):
    if sys.platform != "darwin":
        return ""
    try:
        return subprocess.run(["/usr/sbin/sysctl", "-n", name], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              universal_newlines=True, timeout=5).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return ""


def memory_pressure_level():
    """1 normal, 2 warning, 4 critical (kern.memorystatus_vm_pressure_level); 0 unknown."""
    v = _sysctl("kern.memorystatus_vm_pressure_level")
    return int(v) if v.isdigit() else 0


def swap_used_mb():
    m = re.search(r"used = ([0-9.]+)M", _sysctl("vm.swapusage"))
    return float(m.group(1)) if m else 0.0


def dir_size(path: Path) -> int:
    total = 0
    for root, _dirs, files in os.walk(str(path)):
        for f in files:
            try:
                total += os.lstat(os.path.join(root, f)).st_size
            except OSError:
                pass
    return total


def sample(cfg):
    base = cfg.base if cfg.base.exists() else Path("/")
    du = shutil.disk_usage(str(base))
    load1 = os.getloadavg()[0]
    cores = os.cpu_count() or 1
    out = {"disk_free_gb": round(du.free / 2**30, 2), "load1": round(load1, 2), "load_per_core": round(load1 / cores, 3),
           "memory_pressure": memory_pressure_level(), "swap_used_mb": swap_used_mb(),
           "logs_mb": round(dir_size(cfg.logs) / 2**20, 1) if cfg.logs.exists() else 0.0}
    try:
        with db.connect(cfg.pg_dsn, rw=False, timeout=3) as c:
            n, mx = c.execute("SELECT count(*), current_setting('max_connections')::int FROM pg_stat_activity "
                              "WHERE backend_type = 'client backend'").fetchone()
            out["pg"] = {"ok": True, "connections": n, "max_connections": mx}
    except Exception as e:
        out["pg"] = {"ok": False, "error": type(e).__name__}
    return out


def findings(cfg, s):
    out = []
    if s["disk_free_gb"] < cfg.disk_crit_gb:
        out.append(("low-disk", "critical", "only %.1f GB free on the Production volume" % s["disk_free_gb"], "crit"))
    elif s["disk_free_gb"] < cfg.disk_warn_gb:
        out.append(("low-disk", "warning", "%.1f GB free on the Production volume" % s["disk_free_gb"], "warn"))
    if s["memory_pressure"] >= 4:
        out.append(("memory-pressure", "error", "macOS memory pressure is critical", "crit"))
    elif s["memory_pressure"] == 2:
        out.append(("memory-pressure", "warning", "macOS memory pressure is elevated", "warn"))
    if s["swap_used_mb"] > cfg.swap_warn_mb:
        out.append(("swap", "warning", "swap in use: %.0f MB" % s["swap_used_mb"], "warn"))
    if s["logs_mb"] > cfg.log_warn_mb:
        out.append(("log-size", "warning", "Production logs use %.0f MB" % s["logs_mb"], "warn"))
    pg = s.get("pg") or {}
    if not pg.get("ok"):
        out.append(("postgres-down", "critical", "local Production PostgreSQL is not answering", "down"))
    elif pg["connections"] > 0.8 * pg["max_connections"]:
        out.append(("postgres-connections", "warning", "%d of %d connections in use" % (pg["connections"], pg["max_connections"]), "80"))
    return out


def busy(cfg, s):
    return s["load_per_core"] > cfg.backup_load_max or s["memory_pressure"] >= 2


def backup_decision(cfg, now, last_day, s):
    """('run'|'wait'|'postpone'|'force', window_start). One backup per local day, from BILLIE_BACKUP_HOUR; postponed
    while the Mac is busy, but never by more than BILLIE_BACKUP_MAX_POSTPONE_S (then it runs anyway)."""
    lt = time.localtime(now)
    day = time.strftime("%Y-%m-%d", lt)
    start = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, cfg.backup_hour, 0, 0, 0, 0, -1))
    if last_day == day or now < start:
        return "wait", start
    if busy(cfg, s):
        return ("force", start) if now - start >= cfg.backup_max_postpone_s else ("postpone", start)
    return "run", start


class BackupScheduler:
    def __init__(self, cfg, notifier, log, cmd, clock=time.time):
        self.cfg, self.notify, self.log, self.cmd, self.clock = cfg, notifier, log, cmd, clock
        self.path = cfg.state / "agent-backup.json"
        self.s = util.read_json(self.path, {}) or {}
        self.proc = None
        self.started = 0.0
        self.logged_postpone = None
        self.logfile = cfg.logs / "agent-backup.log"

    def running(self):
        return self.proc is not None and self.proc.poll() is None

    def tick(self, sample_, blocked=False, now=None):
        now = self.clock() if now is None else now
        if self.proc is not None:
            if self.proc.poll() is None:
                return
            rc = self.proc.returncode
            self.proc = None
            try:
                with open(str(self.logfile)) as fh:
                    out = fh.read()[-2000:]
            except OSError:
                out = ""
            self.s["last_rc"] = rc
            self.s["last_finished"] = util.iso(now)
            self.s["seconds"] = round(now - self.started, 1)
            if rc == 0:
                self.s["last_day"] = time.strftime("%Y-%m-%d", time.localtime(self.started))
            else:
                self.s["failures_today"] = int(self.s.get("failures_today", 0)) + 1
                self.notify.notify("backup-failed", "daily backup failed (rc %s)" % rc, "error",
                                   key=time.strftime("%Y-%m-%d"), tail=out.strip()[-300:])
                if self.s["failures_today"] >= 3:
                    self.s["last_day"] = time.strftime("%Y-%m-%d", time.localtime(self.started))  # retry tomorrow
            self.log("backup-done", rc=rc, seconds=self.s["seconds"])
            util.write_json(self.path, self.s)
            return
        if blocked:
            return
        day = time.strftime("%Y-%m-%d", time.localtime(now))
        if self.s.get("failure_day") != day:
            self.s["failure_day"], self.s["failures_today"] = day, 0
        if self.s.get("next_try", 0) > now:
            return
        d, _ = backup_decision(self.cfg, now, self.s.get("last_day"), sample_)
        if d == "postpone":
            if self.logged_postpone != day:
                self.logged_postpone = day
                self.log("backup-postponed", load_per_core=sample_["load_per_core"], pressure=sample_["memory_pressure"])
            self.s["next_try"] = now + 900
            return
        if d in ("run", "force"):
            self.cfg.logs.mkdir(parents=True, exist_ok=True)
            with open(str(self.logfile), "w") as fh:   # child output goes to a file (no pipe to fill up)
                self.proc = subprocess.Popen(self.cmd, stdout=fh, stderr=subprocess.STDOUT)
            self.started = now
            self.s["next_try"] = now + 900
            self.log("backup-start", forced=(d == "force"))
