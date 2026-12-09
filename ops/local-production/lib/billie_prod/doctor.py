"""doctor: hardware, tools and setup readiness."""
from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path

from . import common as c


def _check(name, status, detail, hint=None):
    d = {"name": name, "status": status, "detail": detail}
    if hint:
        d["hint"] = hint
    return d


def collect() -> list:
    res = []
    hw = c.hardware()
    res.append(_check("architecture", "ok" if hw["arch"] == "arm64" else "warn", hw["arch"],
                      None if hw["arch"] == "arm64" else "designed for Apple Silicon; other CPUs untested"))
    res.append(_check("os", "ok" if hw["system"] == "Darwin" else "fail", "%s %s" % (hw["system"], hw["os_version"])))
    ram = hw["ram_gb"]
    res.append(_check("ram", "ok" if ram >= 16 else ("warn" if ram >= 8 else "fail"), "%s GB" % ram,
                      "16 GB or more recommended when sharing the Mac with Development"))
    res.append(_check("cpu", "ok" if hw["cores"] >= 4 else "warn", "%d cores%s" % (hw["cores"], " (%s)" % hw["chip"] if hw.get("chip") else "")))
    free = c.disk_free_gb(c.base())
    res.append(_check("disk", "ok" if free >= 20 else ("warn" if free >= 8 else "fail"), "%s GB free at %s" % (free, c.nearest_existing(c.base()))))

    # PostgreSQL 18
    pgbin = c.pg_bin_dir()
    if pgbin:
        v = c.out([pgbin + "/postgres", "--version"])
        ok = bool(re.search(r"\) 18\.", v))
        res.append(_check("postgresql18", "ok" if ok else "fail", "%s (%s)" % (v, pgbin),
                          None if ok else "brew install postgresql@18"))
        missing = [t for t in ("initdb", "pg_dump", "pg_restore", "pg_ctl", "psql", "pg_isready") if not (Path(pgbin) / t).exists()]
        if missing:
            res.append(_check("postgresql18-tools", "fail", "missing " + ", ".join(missing)))
    else:
        res.append(_check("postgresql18", "fail", "not found", "brew install postgresql@18"))

    # Ruby via mise
    rv = c.ruby_version()
    mise = c.mise_bin()
    runtime_ruby = c.base() / "runtime" / "ruby" / "bin" / "ruby"
    if rv and mise:
        where = c.out([mise, "where", "ruby@" + rv])
        res.append(_check("ruby", "ok" if where else "fail", "%s via mise%s" % (rv, " at " + where if where else " (not installed)"),
                          None if where else "mise install ruby@" + rv))
    else:
        res.append(_check("ruby", "fail", "mise or .ruby-version missing", "brew install mise"))
    res.append(_check("ruby-runtime-copy", "ok" if runtime_ruby.exists() else "warn",
                      str(runtime_ruby) if runtime_ruby.exists() else "not deployed yet",
                      None if runtime_ruby.exists() else "created by 'billie-production deploy'"))

    # Python 3.13 for identity
    py313 = shutil.which("python3.13")
    uv = shutil.which("uv")
    if py313:
        res.append(_check("python3.13", "ok", py313))
    elif uv:
        got = c.out([uv, "python", "find", "3.13"])
        res.append(_check("python3.13", "ok" if got else "warn", got or "uv can install it during deploy"))
    else:
        res.append(_check("python3.13", "fail", "neither python3.13 nor uv found", "brew install uv"))
    res.append(_check("uv", "ok" if uv else "fail", uv or "not found", None if uv else "brew install uv"))

    ctn = shutil.which("cloudflared")
    res.append(_check("cloudflared", "ok" if ctn else "warn", c.out(["cloudflared", "--version"]) if ctn else "not found",
                      None if ctn else "brew install cloudflared"))

    # GPG backup key
    cfg = Path.home() / ".billieweather-backup" / "config"
    recipient = os.environ.get("BILLIE_BACKUP_GPG_RECIPIENT", "")
    if not recipient and cfg.exists():
        m = re.search(r"^BILLIE_BACKUP_GPG_RECIPIENT=(\S+)", cfg.read_text(), re.M)
        recipient = m.group(1).strip("'\"") if m else ""
    gpg = shutil.which("gpg")
    if not gpg:
        res.append(_check("gpg", "fail", "gpg not found", "brew install gnupg"))
    elif not recipient:
        res.append(_check("backup-key", "fail", "no recipient (BILLIE_BACKUP_GPG_RECIPIENT or ~/.billieweather-backup/config)"))
    else:
        r = c.run([gpg, "--batch", "--list-keys", recipient])
        res.append(_check("backup-key", "ok" if r.returncode == 0 else "fail",
                          "public key for the configured recipient is %s" % ("present" if r.returncode == 0 else "missing")))
        r = c.run([gpg, "--batch", "--list-secret-keys", recipient])
        res.append(_check("backup-private-key", "ok" if r.returncode == 0 else "warn",
                          "private key %s" % ("present (restore possible)" if r.returncode == 0 else "not on this Mac (backups cannot be decrypted here)")))

    # FileVault / power
    if os.uname().sysname == "Darwin":
        fv = c.out(["fdesetup", "status"])
        res.append(_check("filevault", "ok" if "On" in fv else "warn", fv or "unknown",
                          "with FileVault on, local Production waits for unlock after power loss (cloud failover covers it)"))
        pm = c.out(["pmset", "-g"])
        m = re.search(r"^\s*sleep\s+(\d+)", pm, re.M)
        res.append(_check("sleep", "ok" if m and m.group(1) == "0" else "warn", "system sleep=%s" % (m.group(1) if m else "unknown"),
                          "sudo pmset -a sleep 0 (done by privileged-setup.sh)"))

    # privileged setup
    user_ok = all(c.run(["id", u]).returncode == 0 for u in (c.SERVICE_USER, c.PG_USER))
    plists = [s for s in c.SERVICES if Path(c.PLIST_DIR, c.LABEL_PREFIX + s + ".plist").exists()]
    base_ok = c.base().is_dir()
    done = user_ok and base_ok and len(plists) == len(c.SERVICES)
    if c.is_default_base():
        res.append(_check("privileged-setup", "ok" if done else "warn",
                          "role=%s base=%s plists=%d/%d" % ("yes" if user_ok else "no", "yes" if base_ok else "no", len(plists), len(c.SERVICES)),
                          None if done else "owner runs: sudo ops/local-production/bin/privileged-setup.sh"))
    else:
        res.append(_check("privileged-setup", "ok" if base_ok else "warn", "scratch base %s (direct mode, no launchd)" % c.base()))
    return res


def run(ctx, args) -> int:
    results = collect()
    worst = "ok"
    for r in results:
        if r["status"] == "fail":
            worst = "fail"
        elif r["status"] == "warn" and worst == "ok":
            worst = "warn"
    ctx.log("doctor", overall=worst)
    ctx.emit({"overall": worst, "checks": results, "hardware": c.hardware(), "base": str(c.base())})
    for r in results:
        ctx.say("[%-4s] %-20s %s%s" % (r["status"].upper(), r["name"], r["detail"], ("   -> " + r["hint"]) if r.get("hint") and r["status"] != "ok" else ""))
    ctx.say("overall: " + worst)
    return 1 if worst == "fail" else 0
