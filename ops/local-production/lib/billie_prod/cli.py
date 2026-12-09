"""billie-production command line."""
from __future__ import annotations

import argparse
import os
import subprocess
import sys

from . import common as c
from . import deploy, doctor, services

STUBS = {
    "install": ("W5", "guided install (privileged setup is ops/local-production/bin/privileged-setup.sh, run once by the owner)"),
    "configure": ("W5", "write secrets/config into $BASE/secrets"),
    "sync": ("W7", "local -> Neon Free standby applier"),
    "failover": ("W7", "ownership transfer to Cloud Run"),
    "failback": ("W7", "reconcile cloud writes and return ownership"),
    "export": ("W9", "encrypted migration package"),
    "import": ("W9", "restore from a migration package / Mac-to-Mac handover"),
    "upgrade": ("W9", "release workflow integration with ops/release.sh"),
    "uninstall": ("W5", "remove services, keep data unless told otherwise"),
}


def _delegate(script, args, ctx):
    cmd = ["bash", str(c.LOCAL_PROD_DIR / script)] + list(args)
    if ctx.dry_run:
        cmd.append("--dry-run")
    r = subprocess.run(cmd, env=dict(os.environ, BILLIE_PROD_BASE=str(c.base())))
    return r.returncode


def build_parser():
    p = argparse.ArgumentParser(prog="billie-production", description="Local-first Production control for BillieWeather")
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--dry-run", action="store_true", help="print what would happen, change nothing")
    common.add_argument("--json", action="store_true", help="machine-readable output")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("doctor", parents=[common], help="check hardware, tools and setup")
    d = sub.add_parser("deploy", parents=[common], help="install a commit into releases/ and switch current")
    d.add_argument("--sha", help="commit-ish (default HEAD)")
    d.add_argument("--skip-deps", action="store_true", help="do not install ruby/gems/venv/assets")
    d.add_argument("--skip-assets", action="store_true")
    d.add_argument("--restart", action="store_true", help="restart services after switching")
    d.add_argument("--archive-path", action="append", help="limit the archive to a path (testing)")
    r = sub.add_parser("rollback", parents=[common], help="switch current back to the previous release")
    r.add_argument("--restart", action="store_true")
    for n in ("start", "restart"):
        s = sub.add_parser(n, parents=[common], help=n + " services")
        s.add_argument("services", nargs="*")
    s = sub.add_parser("stop", parents=[common], help="stop services")
    s.add_argument("services", nargs="*")
    s.add_argument("--disable", action="store_true", help="also disable the LaunchDaemon (stays down after reboot)")
    s = sub.add_parser("status", parents=[common], help="service states")
    s.add_argument("services", nargs="*")
    s.add_argument("--strict", action="store_true", help="exit 1 unless postgres, rails and identity run")
    sub.add_parser("health", parents=[common], help="probe postgres, rails and identity")
    b = sub.add_parser("backup", parents=[common], help="encrypted, restore-verified backup now")
    b.add_argument("rest", nargs=argparse.REMAINDER)
    rs = sub.add_parser("restore", parents=[common], help="restore a backup into a NEW database")
    rs.add_argument("rest", nargs=argparse.REMAINDER)
    dv = sub.add_parser("dev-db", parents=[common], help="Dev/Test/campaign database tooling")
    dv.add_argument("rest", nargs=argparse.REMAINDER)
    for n, (w, desc) in STUBS.items():
        sub.add_parser(n, parents=[common], help="(not yet implemented, workstream %s) %s" % (w, desc))
    return p


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    ctx = c.Ctx(dry_run=getattr(args, "dry_run", False), as_json=getattr(args, "json", False))
    cmd = args.cmd
    if cmd in STUBS:
        w, desc = STUBS[cmd]
        msg = "billie-production %s: not yet implemented (workstream %s): %s" % (cmd, w, desc)
        if ctx.as_json:
            ctx.emit({"implemented": False, "workstream": w, "command": cmd})
        else:
            print(msg, file=sys.stderr)
        return 3
    if cmd == "doctor":
        return doctor.run(ctx, args)
    if cmd == "deploy":
        return deploy.deploy(ctx, args)
    if cmd == "rollback":
        return deploy.rollback(ctx, args)
    if cmd == "start":
        return services.start(ctx, args)
    if cmd == "stop":
        return services.stop(ctx, args)
    if cmd == "restart":
        return services.restart(ctx, args)
    if cmd == "status":
        return services.status(ctx, args)
    if cmd == "health":
        return services.health(ctx, args)
    if cmd == "backup":
        return _delegate("backup/backup.sh", args.rest, ctx)
    if cmd == "restore":
        return _delegate("backup/restore.sh", args.rest, ctx)
    if cmd == "dev-db":
        for cand in ("devdb/billie-dev-db", "devdb/bin/billie-dev-db"):
            if (c.LOCAL_PROD_DIR / cand).exists():
                return subprocess.call(["bash", str(c.LOCAL_PROD_DIR / cand)] + args.rest)
        print("billie-production dev-db: not yet implemented (workstream W6b: ops/local-production/devdb)", file=sys.stderr)
        return 3
    return 2
