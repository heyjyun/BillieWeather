"""Shared helpers: paths, structured logging, hardware detection, command running."""
from __future__ import annotations

import datetime
import json
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path

DEFAULT_BASE = "/Library/BillieWeather/production"
SERVICES = ["postgres", "rails", "identity", "worker", "scheduler", "tunnel", "ocr", "agent"]
SERVICE_USER = "_billieprod"
LABEL_PREFIX = "com.billieweather.prod."
LAUNCHCTL = "/bin/launchctl"
PLIST_DIR = "/Library/LaunchDaemons"

HERE = Path(__file__).resolve()
LOCAL_PROD_DIR = HERE.parents[2]          # .../ops/local-production
REPO_ROOT = HERE.parents[4]               # repository (or release) root


def base() -> Path:
    return Path(os.environ.get("BILLIE_PROD_BASE", DEFAULT_BASE))


def is_default_base() -> bool:
    return str(base()) == DEFAULT_BASE


def now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Ctx:
    """Per-invocation options."""

    def __init__(self, dry_run: bool = False, as_json: bool = False):
        self.dry_run = dry_run
        self.as_json = as_json
        self.events = []

    def say(self, msg: str) -> None:
        if not self.as_json:
            print(msg)

    def log(self, event: str, **fields) -> None:
        rec = {"ts": now_iso(), "event": event, "dry_run": self.dry_run}
        rec.update(fields)
        self.events.append(rec)
        try:
            logdir = base() / "logs"
            if logdir.is_dir() and os.access(logdir, os.W_OK):
                with open(logdir / "billie-production.jsonl", "a") as fh:
                    fh.write(json.dumps(rec, sort_keys=True) + "\n")
        except OSError:
            pass

    def emit(self, payload: dict) -> None:
        if self.as_json:
            print(json.dumps(payload, indent=2, sort_keys=True))


def run(cmd, ctx: Ctx = None, check=False, capture=True, env=None, cwd=None, timeout=None):
    """Run a command (list). In dry-run mode only prints it. Returns CompletedProcess or None."""
    shown = " ".join(str(c) for c in cmd)
    if ctx and ctx.dry_run:
        ctx.say("+ (dry-run) " + shown)
        return None
    if ctx:
        ctx.log("exec", cmd=shown)
    full_env = dict(os.environ)
    if env:
        full_env.update(env)
    try:
        return subprocess.run([str(c) for c in cmd], check=check, env=full_env, cwd=cwd, timeout=timeout,
                              stdout=subprocess.PIPE if capture else None,
                              stderr=subprocess.STDOUT if capture else None, universal_newlines=True)
    except FileNotFoundError as e:
        return subprocess.CompletedProcess(cmd, 127, stdout=str(e))
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(cmd, 124, stdout="timeout")


def out(cmd, **kw) -> str:
    r = run(cmd, **kw)
    return (r.stdout or "").strip() if r is not None and r.returncode == 0 else ""


def hardware() -> dict:
    info = {"arch": platform.machine(), "system": platform.system(), "os_version": platform.mac_ver()[0] or platform.release()}
    info["cores"] = os.cpu_count() or 1
    ram = 0
    if sys.platform == "darwin":
        v = out(["sysctl", "-n", "hw.memsize"])
        ram = int(v) if v.isdigit() else 0
        info["chip"] = out(["sysctl", "-n", "machdep.cpu.brand_string"]) or None
    else:
        try:
            ram = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
        except (ValueError, OSError):
            pass
    info["ram_bytes"] = ram
    info["ram_gb"] = round(ram / 2**30, 1)
    return info


def nearest_existing(p: Path) -> Path:
    p = Path(p)
    while not p.exists() and p != p.parent:
        p = p.parent
    return p


def disk_free_gb(p: Path) -> float:
    return round(shutil.disk_usage(str(nearest_existing(p))).free / 2**30, 1)


def pg_bin_dir() -> str:
    """PostgreSQL 18 bin dir: BILLIE_PG_BIN, Homebrew postgresql@18, or PATH."""
    cands = []
    if os.environ.get("BILLIE_PG_BIN"):
        cands.append(os.environ["BILLIE_PG_BIN"])
    cands += ["/opt/homebrew/opt/postgresql@18/bin", "/usr/local/opt/postgresql@18/bin"]
    w = shutil.which("postgres")
    if w:
        cands.append(str(Path(w).parent))
    for c in cands:
        if (Path(c) / "postgres").exists() and (Path(c) / "initdb").exists():
            return c
    return ""


def ruby_version() -> str:
    for name in (".ruby-version", ".tool-versions"):
        f = REPO_ROOT / name
        if f.exists():
            for line in f.read_text().splitlines():
                line = line.strip()
                if name == ".ruby-version" and line:
                    return line.replace("ruby-", "")
                if line.startswith("ruby "):
                    return line.split()[1]
    return ""


def mise_bin() -> str:
    return shutil.which("mise") or next((p for p in ("/opt/homebrew/bin/mise", "/usr/local/bin/mise") if os.path.exists(p)), "")
