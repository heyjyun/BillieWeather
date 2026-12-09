"""uninstall: stop and disable the services; keep data unless --purge-data with a typed confirmation.

Never deletes $BASE/backups (and never anything outside $BASE). Root-owned leftovers (LaunchDaemon plists, the sudoers
drop-in, the _billieprod account) are listed, not removed: removing them needs the owner's sudo.
"""
from __future__ import annotations

import os
import shutil
import socket
import subprocess
import sys
from pathlib import Path

from . import common as c
from . import services

PURGE_DIRS = ["current", "releases", "runtime", "pgdata", "storage", "secrets", "state", "control", "logs", "run", "tmp"]


class _ns:
    def __init__(self, **kw):
        self.services = None
        self.disable = True
        self.__dict__.update(kw)


def confirm_phrase() -> str:
    return "delete billie production data on %s" % socket.gethostname()


def _rm(path: Path) -> None:
    if not (path.exists() or path.is_symlink()):
        return
    if path.is_symlink():
        path.unlink()
        return
    try:
        shutil.rmtree(str(path))
        return
    except OSError:
        pass
    accounts = [c.SERVICE_USER] + ([c.PG_USER] if hasattr(c, "PG_USER") else [])
    for acct in (accounts if c.is_default_base() else []):
        if subprocess.run(["sudo", "-n", "-u", acct, "rm", "-rf", str(path)]).returncode == 0 and not path.exists():
            return
    raise SystemExit("could not remove %s" % path)


def root_cleanup_commands() -> list:
    return ["sudo rm -f %s/%s*.plist" % (c.PLIST_DIR, c.LABEL_PREFIX), "sudo rm -f /etc/sudoers.d/billieweather-production",
            "sudo dscl . -delete /Users/%s ; sudo dscl . -delete /Groups/%s   (only when the data is gone and you will not reinstall)" % (c.SERVICE_USER, c.SERVICE_USER)]


def run(ctx, args) -> int:
    base = c.base()
    ctx.say("uninstall: %s (%s)" % (base, "dry-run" if ctx.dry_run else "apply"))
    ctx.say("  1. stop and disable services: %s" % ", ".join(c.SERVICES))
    if args.purge_data:
        ctx.say("  2. PURGE DATA: %s ; backups/ is never touched" % ", ".join(PURGE_DIRS))
        ctx.say("     typed confirmation required: %r" % confirm_phrase())
    else:
        ctx.say("  2. data kept (pgdata, storage, secrets, state, releases, backups); add --purge-data to delete everything except backups")
    if ctx.dry_run:
        ctx.emit({"dry_run": True, "purge": bool(args.purge_data)})
        return 0
    if args.purge_data:
        typed = args.confirm
        if typed is None:
            if not sys.stdin.isatty():
                ctx.say("uninstall: --purge-data needs the confirmation typed on a TTY (or --confirm TEXT). Nothing changed.")
                return 2
            typed = input("type exactly `%s` to continue: " % confirm_phrase())
        if typed.strip() != confirm_phrase():
            ctx.say("uninstall: confirmation text did not match. Nothing changed.")
            return 2
        if not base.is_absolute() or str(base) in ("/", str(Path.home())) or len(base.parts) < 3:
            ctx.say("uninstall: refusing to purge suspicious base %s" % base)
            return 2
    rc = services.stop(ctx, _ns())
    if args.purge_data:
        for d in PURGE_DIRS:
            _rm(base / d)
            ctx.say("  removed %s" % (base / d))
        ctx.log("uninstall-purge", base=str(base))
        ctx.say("uninstall: data purged. Kept: %s" % (base / "backups"))
    else:
        ctx.log("uninstall", base=str(base))
        ctx.say("uninstall: services stopped; all data kept.")
    ctx.say("Root-owned leftovers (not removed, need your sudo):")
    for cmd in root_cleanup_commands():
        ctx.say("  " + cmd)
    ctx.emit({"ok": rc == 0, "purged": bool(args.purge_data)})
    return 0 if rc in (0, None) else rc
