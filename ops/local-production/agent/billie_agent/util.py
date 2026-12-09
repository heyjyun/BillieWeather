"""Clock, atomic state files and structured logging."""
from __future__ import annotations

import datetime
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def mono() -> float:
    """System-wide monotonic seconds that keep counting while the Mac sleeps.

    On macOS CLOCK_MONOTONIC is mach_continuous_time (includes sleep) and is shared by all processes, so a restarted
    agent or the watchdog can compare deadlines written by another process. Python's time.monotonic() on macOS is
    mach_absolute_time, which stops during sleep and would make a lease look valid for longer than it is."""
    if hasattr(time, "clock_gettime") and hasattr(time, "CLOCK_MONOTONIC"):
        return time.clock_gettime(time.CLOCK_MONOTONIC)
    return time.monotonic()


_BOOT = None


def boot_id() -> str:
    """Identifies this boot: monotonic deadlines from another boot are meaningless."""
    global _BOOT
    if _BOOT is None:
        v = ""
        if sys.platform == "darwin":
            try:
                v = subprocess.run(["/usr/sbin/sysctl", "-n", "kern.boottime"], stdout=subprocess.PIPE,
                                   stderr=subprocess.DEVNULL, universal_newlines=True, timeout=5).stdout.strip()
            except (OSError, subprocess.TimeoutExpired):
                v = ""
            v = v.split("}")[0] + "}" if "}" in v else v
        else:
            try:
                v = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
            except OSError:
                v = ""
        _BOOT = v or "unknown-boot"
    return _BOOT


def utcnow() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def iso(ts: float = None) -> str:
    d = utcnow() if ts is None else datetime.datetime.fromtimestamp(ts, datetime.timezone.utc)
    return d.strftime("%Y-%m-%dT%H:%M:%SZ")


def read_json(path, default=None):
    try:
        with open(path) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def write_json(path, data, mode=0o640):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix="." + path.name + ".", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w") as fh:
            json.dump(data, fh, indent=1, sort_keys=True, default=str)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp, mode)
        os.replace(tmp, str(path))
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


class Log:
    """JSON lines to $BASE/logs/agent.jsonl (self-rotating) and stderr (launchd log)."""

    def __init__(self, logdir, name="agent", max_bytes=20 * 2**20, keep=3, stderr=True):
        self.path = Path(logdir) / (name + ".jsonl")
        self.max_bytes, self.keep, self.stderr = max_bytes, keep, stderr

    def _rotate(self):
        try:
            if self.path.stat().st_size < self.max_bytes:
                return
        except OSError:
            return
        for i in range(self.keep - 1, 0, -1):
            src = self.path.with_suffix(".jsonl.%d" % i)
            if src.exists():
                os.replace(str(src), str(self.path.with_suffix(".jsonl.%d" % (i + 1))))
        os.replace(str(self.path), str(self.path.with_suffix(".jsonl.1")))

    def __call__(self, event, **fields):
        rec = {"ts": iso(), "event": event}
        rec.update(fields)
        line = json.dumps(rec, sort_keys=True, default=str)
        if self.stderr:
            print(line, file=sys.stderr, flush=True)
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self._rotate()
            with open(str(self.path), "a") as fh:
                fh.write(line + "\n")
        except OSError:
            pass
        return rec


def lsn_int(s):
    if not s:
        return None
    hi, lo = str(s).split("/")
    return (int(hi, 16) << 32) | int(lo, 16)


def lsn_str(v):
    return "%X/%X" % (v >> 32, v & 0xFFFFFFFF)
