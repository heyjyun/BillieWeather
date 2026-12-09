"""Notifications: JSON records in $BASE/state/notifications/ (same format as backup/bkcommon.notify), de-duplicated,
delivered with macOS `osascript display notification` when the agent runs in the console user's session, plus a daily
digest file. FAILOVER_PROTOCOL.md defines no Mac -> Worker notify path; the coordinator itself e-mails transitions
(optional send_email binding). Nothing secret is ever written into a notification."""
from __future__ import annotations

import datetime
import getpass
import json
import os
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

from . import util

SEVERITIES = ("info", "warning", "error", "critical")
DEDUP_WINDOW_S = {"info": 24 * 3600, "warning": 6 * 3600, "error": 3 * 3600, "critical": 3600}


def _stamp(t=None):
    return datetime.datetime.fromtimestamp(t or time.time(), datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")


class Notifier:
    def __init__(self, state_dir, log=None, osascript="auto", clock=time.time):
        self.dir = Path(state_dir) / "notifications"
        self.dedup_file = Path(state_dir) / "notify-dedup.json"
        self.log = log or (lambda *a, **k: None)
        self.osascript = osascript
        self.clock = clock
        self.lock = threading.Lock()

    def notify(self, kind, message, severity="warning", key=None, **details):
        """Write one record unless the same (kind, key) was notified within its de-duplication window.
        Returns the record path, or None when suppressed."""
        if severity not in SEVERITIES:
            severity = "warning"
        dkey = "%s:%s" % (kind, key if key is not None else "")
        now = self.clock()
        with self.lock:
            seen = util.read_json(self.dedup_file, {}) or {}
            last = seen.get(dkey)
            if last and now - float(last.get("at", 0)) < DEDUP_WINDOW_S[severity] and last.get("severity") == severity:
                return None
            seen[dkey] = {"at": now, "severity": severity}
            # forget keys older than a week
            seen = {k: v for k, v in seen.items() if now - float(v.get("at", 0)) < 7 * 86400}
            util.write_json(self.dedup_file, seen)
            rec = {"kind": kind, "severity": severity, "message": str(message)[:500], "ts": _stamp(now),
                   "host": socket.gethostname(), "details": details, "delivered": False, "source": "agent"}
            self.dir.mkdir(parents=True, exist_ok=True)
            p = self.dir / ("%s-%s.json" % (rec["ts"], kind))
            i = 1
            while p.exists():
                p = self.dir / ("%s-%s-%d.json" % (rec["ts"], kind, i))
                i += 1
            util.write_json(p, rec)
        self.log("notify", kind=kind, severity=severity, message=str(message)[:200])
        return p

    # ---- delivery
    def _gui_available(self):
        if self.osascript == "0" or sys.platform != "darwin" or not os.path.exists("/usr/bin/osascript"):
            return False
        try:
            st = os.stat("/dev/console")
            return st.st_uid == os.getuid() and getpass.getuser() != "root"
        except OSError:
            return False

    def _osascript(self, title, text):
        try:
            r = subprocess.run(["/usr/bin/osascript", "-e", "on run argv", "-e",
                                "display notification (item 1 of argv) with title (item 2 of argv)", "-e", "end run",
                                text[:240], title[:60]], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
            return r.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            return False

    def deliver_pending(self):
        """Mark every undelivered record (agent or backup.sh) delivered via the available channels."""
        if not self.dir.is_dir():
            return 0
        gui = self._gui_available()
        n = 0
        for p in sorted(self.dir.glob("*.json")):
            if p.name.startswith("digest-"):
                continue
            rec = util.read_json(p)
            if not isinstance(rec, dict) or rec.get("delivered"):
                continue
            channels = ["file"]
            if gui and rec.get("severity") in ("warning", "error", "critical") and \
                    self._osascript("BillieWeather Production: %s" % rec.get("kind"), rec.get("message", "")):
                channels.append("osascript")
            rec["delivered"] = True
            rec["channels"] = channels
            rec["delivered_at"] = util.iso()
            try:
                util.write_json(p, rec)
                n += 1
            except OSError:
                pass
        return n

    def digest(self, day: datetime.date):
        """Write notifications/digest-<day>.json once (UTC day) summarizing that day's records."""
        out = self.dir / ("digest-%s.json" % day.isoformat())
        if out.exists():
            return None
        prefix = day.strftime("%Y%m%d")
        recs = []
        for p in sorted(self.dir.glob(prefix + "T*.json")):
            r = util.read_json(p)
            if isinstance(r, dict):
                recs.append({"kind": r.get("kind"), "severity": r.get("severity"), "ts": r.get("ts"),
                             "message": r.get("message", "")[:200]})
        counts = {}
        for r in recs:
            counts[r["kind"]] = counts.get(r["kind"], 0) + 1
        data = {"day": day.isoformat(), "total": len(recs), "by_kind": counts, "records": recs[-200:]}
        self.dir.mkdir(parents=True, exist_ok=True)
        util.write_json(out, data)
        if recs and self._gui_available():
            self._osascript("BillieWeather Production digest", "%d notifications on %s: %s" % (
                len(recs), day.isoformat(), json.dumps(counts, sort_keys=True)))
        return out
