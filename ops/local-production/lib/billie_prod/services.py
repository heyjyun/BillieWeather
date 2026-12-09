"""start / stop / restart / status / health.

Installed mode (default base): `sudo -n /bin/launchctl ...` using exactly the commands the sudoers drop-in
(privileged-setup.sh) allows. Scratch mode (BILLIE_PROD_BASE elsewhere): services run directly as the current
user with pidfiles in $BASE/run, so everything is testable without root.
"""
from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import time
import urllib.request
from pathlib import Path

from . import common as c

CORE = ["postgres", "rails", "identity"]


def _label(s): return c.LABEL_PREFIX + s
def _plist(s): return "%s/%s.plist" % (c.PLIST_DIR, _label(s))


def installed() -> bool:
    return (c.is_default_base() and all(c.run(["id", u]).returncode == 0 for u in (c.SERVICE_USER, c.PG_USER))
            and all(Path(_plist(s)).exists() for s in c.SERVICES))


def mode() -> str:
    return "launchd" if c.is_default_base() else "direct"


def pick(args) -> list:
    names = getattr(args, "services", None) or c.SERVICES
    bad = [n for n in names if n not in c.SERVICES]
    if bad:
        raise SystemExit("unknown service(s): %s (valid: %s)" % (", ".join(bad), ", ".join(c.SERVICES)))
    return list(names)


def run_service_path() -> Path:
    cur = c.current_link() / "ops" / "local-production" / "bin" / "run-service"
    return cur if cur.exists() else c.LOCAL_PROD_DIR / "bin" / "run-service"


# ---------- launchd mode ----------
def _sudo(ctx, *argv):
    cmd = ["sudo", "-n", c.LAUNCHCTL] + list(argv)
    if ctx.dry_run or not installed():
        ctx.say(("+ (dry-run) " if ctx.dry_run else "+ (not set up; would run) ") + " ".join(cmd))
        return None
    return c.run(cmd, ctx)


def _launchd_state(s):
    r = c.run(["sudo", "-n", c.LAUNCHCTL, "print", "system/" + _label(s)])
    if r.returncode != 0:
        return {"state": "not-loaded", "pid": None}
    txt = r.stdout
    st = re.search(r"^\s*state = (\S+)", txt, re.M)
    pid = re.search(r"^\s*pid = (\d+)", txt, re.M)
    ex = re.search(r"last exit code = (\S+)", txt)
    return {"state": st.group(1) if st else "loaded", "pid": int(pid.group(1)) if pid else None,
            "last_exit": ex.group(1) if ex else None}


# ---------- direct mode ----------
def _pidfile(s): return c.base() / "run" / (s + ".service.pid")


def _direct_pid(s):
    try:
        pid = int(_pidfile(s).read_text().strip())
        os.kill(pid, 0)
        return pid
    except (OSError, ValueError):
        return None


def _direct_start(ctx, s):
    if _direct_pid(s):
        ctx.say("%s already running" % s)
        return 0
    for d in ("run", "logs"):
        (c.base() / d).mkdir(parents=True, exist_ok=True)
    if ctx.dry_run:
        ctx.say("+ (dry-run) bash %s %s" % (run_service_path(), s))
        return 0
    logf = open(c.base() / "logs" / (s + ".launchd.log"), "ab")
    p = subprocess.Popen(["bash", str(run_service_path()), s], stdout=logf, stderr=logf, stdin=subprocess.DEVNULL,
                         start_new_session=True, env=dict(os.environ, BILLIE_PROD_BASE=str(c.base())))
    _pidfile(s).write_text(str(p.pid))
    time.sleep(0.5)
    ctx.log("start", service=s, mode="direct", pid=p.pid)
    ctx.say("started %s (pid %d)" % (s, p.pid))
    return 0


def _direct_stop(ctx, s):
    pid = _direct_pid(s)
    if not pid:
        ctx.say("%s not running" % s)
        return 0
    if ctx.dry_run:
        ctx.say("+ (dry-run) kill -TERM %d  # %s" % (pid, s))
        return 0
    try:
        os.killpg(pid, signal.SIGTERM)
    except OSError:
        os.kill(pid, signal.SIGTERM)
    for _ in range(100):
        try:
            os.kill(pid, 0)
        except OSError:
            break
        time.sleep(0.2)
    else:
        try:
            os.killpg(pid, signal.SIGKILL)
        except OSError:
            pass
    try:
        _pidfile(s).unlink()
    except OSError:
        pass
    ctx.log("stop", service=s, mode="direct", pid=pid)
    ctx.say("stopped %s" % s)
    return 0


# ---------- commands ----------
def start(ctx, args) -> int:
    rc = 0
    for s in pick(args):
        if mode() == "direct":
            rc |= _direct_start(ctx, s)
            continue
        _sudo(ctx, "enable", "system/" + _label(s))
        if installed() and not ctx.dry_run and _launchd_state(s)["state"] != "not-loaded":
            ctx.say("%s already loaded; kickstart" % s)
            _sudo(ctx, "kickstart", "-k", "system/" + _label(s))
        else:
            _sudo(ctx, "bootstrap", "system", _plist(s))
        ctx.log("start", service=s, mode="launchd")
    return rc if installed() or ctx.dry_run or mode() == "direct" else 4


def stop(ctx, args) -> int:
    rc = 0
    for s in reversed(pick(args)):
        if mode() == "direct":
            rc |= _direct_stop(ctx, s)
        else:
            _sudo(ctx, "bootout", "system/" + _label(s))
            if getattr(args, "disable", False):
                _sudo(ctx, "disable", "system/" + _label(s))
            ctx.log("stop", service=s, mode="launchd")
    return rc if installed() or ctx.dry_run or mode() == "direct" else 4


def restart(ctx, args) -> int:
    if mode() == "direct":
        stop(ctx, args)
        return start(ctx, args)
    rc = 0
    for s in pick(args):
        _sudo(ctx, "kickstart", "-k", "system/" + _label(s))
        ctx.log("restart", service=s, mode="launchd")
    return rc if installed() or ctx.dry_run else 4


def status(ctx, args) -> int:
    rows = {}
    for s in pick(args):
        if mode() == "direct":
            pid = _direct_pid(s)
            rows[s] = {"state": "running" if pid else "stopped", "pid": pid}
        elif installed():
            rows[s] = _launchd_state(s)
        else:
            rows[s] = {"state": "not-installed", "pid": None}
    cfg = {"mode": mode(), "base": str(c.base()), "set_up": installed() if mode() == "launchd" else True}
    cur = c.current_link()
    cfg["current_release"] = cur.resolve().name if cur.is_symlink() else None
    ctx.emit(dict(cfg, services=rows))
    ctx.say("mode=%s base=%s release=%s" % (cfg["mode"], cfg["base"], cfg["current_release"]))
    for s, r in rows.items():
        ctx.say("  %-10s %-14s %s" % (s, r["state"], ("pid %s" % r["pid"]) if r.get("pid") else ""))
    if mode() == "launchd" and not installed():
        ctx.say("privileged setup not done: owner runs  sudo ops/local-production/bin/privileged-setup.sh")
        ctx.say("would query: sudo -n %s print system/%s<service>" % (c.LAUNCHCTL, c.LABEL_PREFIX))
    if getattr(args, "strict", False):
        return 0 if all(rows.get(s, {}).get("state") in ("running",) for s in CORE if s in rows) else 1
    return 0


def _http(url, timeout=3):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return r.status
    except Exception as e:  # noqa: BLE001
        return getattr(e, "code", None) or str(type(e).__name__)


def health(ctx, args) -> int:
    pgbin = c.pg_bin_dir()
    port = os.environ.get("BILLIE_PROD_PG_PORT", "5433")
    checks = {}
    if pgbin:
        # TCP: the socket directory belongs to the cluster account and is not reachable by the owner or the services
        r = c.run([pgbin + "/pg_isready", "-h", "127.0.0.1", "-p", port, "-t", "3"])
        checks["postgres"] = "ok" if r.returncode == 0 else "down"
    else:
        checks["postgres"] = "no-pg18"
    rp = os.environ.get("BILLIE_PROD_RAILS_PORT", "3100")
    ip = os.environ.get("BILLIE_PROD_IDENTITY_PORT", "8200")
    st = _http("http://127.0.0.1:%s/up" % rp)
    checks["rails"] = "ok" if st == 200 else "down (%s)" % st
    st = _http("http://127.0.0.1:%s/health" % ip)
    checks["identity"] = "ok" if st == 200 else "down (%s)" % st
    healthy = all(v == "ok" for v in checks.values())
    ctx.emit({"healthy": healthy, "checks": checks})
    for k, v in checks.items():
        ctx.say("  %-10s %s" % (k, v))
    ctx.say("healthy" if healthy else "UNHEALTHY")
    ctx.log("health", healthy=healthy, **{k: v for k, v in checks.items()})
    return 0 if healthy else 1
