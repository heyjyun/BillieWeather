"""Dead-man's switch for the write fence: a child process of the agent.

The parent sends `D <deadline_mono>` lines (or `D none`) on stdin; the watchdog acknowledges each with `OK <value>`
after it has processed every earlier line. It closes the fence when the monotonic clock reaches
deadline - fence_lead, independently of the parent, so a hung parent (stuck DNS, deadlock, blocked I/O) cannot keep
the gate open. When stdin reaches EOF (the parent died or exited) it closes the fence immediately and exits.

The parent sends the new deadline and waits for the acknowledgement BEFORE opening the gate, so the watchdog can
never act on a deadline older than the one the gate was opened with.
"""
from __future__ import annotations

import os
import select
import subprocess
import sys
import time

from . import fence, util


def run(cfg, log, initial_deadline=None):
    deadline = initial_deadline
    closed_for = object()        # deadline value we already closed for
    lead = cfg.fence_lead_ms / 1000.0
    fd = sys.stdin.fileno()
    buf = b""
    log("watchdog-start", pid=os.getpid(), deadline=deadline)
    while True:
        now = util.mono()
        if (deadline is None or now >= deadline - lead) and closed_for != deadline:
            try:
                fence.close(cfg, "watchdog: lease deadline" if deadline is not None else "watchdog: no lease", log=log)
                closed_for = deadline
            except Exception as e:
                log("watchdog-close-failed", error="%s: %s" % (type(e).__name__, str(e)[:200]))
                time.sleep(1.0)      # retry about once a second while the database is unreachable
        timeout = cfg.tick_s if deadline is None else max(0.05, min(cfg.tick_s, deadline - lead - util.mono()))
        r, _, _ = select.select([fd], [], [], timeout)
        if not r:
            continue
        chunk = os.read(fd, 4096)
        if not chunk:
            log("watchdog-parent-gone")
            for _ in range(3):
                try:
                    fence.close(cfg, "watchdog: agent exited", log=log)
                    break
                except Exception as e:
                    log("watchdog-close-failed", error="%s: %s" % (type(e).__name__, str(e)[:200]))
                    time.sleep(1)
            return 0
        buf += chunk
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            parts = line.decode().split()
            if len(parts) == 2 and parts[0] == "D":
                deadline = None if parts[1] == "none" else float(parts[1])
                # an already-passed deadline: close before acknowledging
                if deadline is None or util.mono() >= deadline - lead:
                    try:
                        fence.close(cfg, "watchdog: deadline already passed", log=log)
                        closed_for = deadline
                    except Exception as e:
                        log("watchdog-close-failed", error=type(e).__name__)
                sys.stdout.write("OK %s\n" % parts[1])
                sys.stdout.flush()


class WatchdogHandle:
    """Parent side."""

    def __init__(self, cmd, env=None, log=None):
        self.cmd, self.env, self.log = cmd, env, log or (lambda *a, **k: None)
        self.proc = None

    def start(self):
        self.proc = subprocess.Popen(self.cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=self.env,
                                     close_fds=True)
        return self

    def alive(self):
        return self.proc is not None and self.proc.poll() is None

    def set_deadline(self, deadline, timeout=3.0) -> bool:
        """Send the deadline and wait for the acknowledgement. False = not acknowledged (do not open the gate)."""
        if not self.alive():
            return False
        val = "none" if deadline is None else repr(float(deadline))
        try:
            self.proc.stdin.write(("D %s\n" % val).encode())
            self.proc.stdin.flush()
            fd = self.proc.stdout.fileno()
            end = time.time() + timeout
            buf = b""
            while time.time() < end:
                r, _, _ = select.select([fd], [], [], max(0.01, end - time.time()))
                if not r:
                    break
                chunk = os.read(fd, 4096)
                if not chunk:
                    return False
                buf += chunk
                for line in buf.decode().splitlines():
                    if line.strip() == "OK " + val:
                        return True
        except (OSError, ValueError):
            return False
        return False

    def stop(self, timeout=10):
        if self.proc is None:
            return
        try:
            self.proc.stdin.close()
        except OSError:
            pass
        try:
            self.proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            self.proc.kill()
