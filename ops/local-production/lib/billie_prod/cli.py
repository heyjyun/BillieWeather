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
    """Run a backup/restore script. Installed mode: as the cluster owner (_billieprod) via sudo -n, with the owner's
    GPG public key imported into a keyring under $BASE/state/gnupg (the service user has no home). Not exercised on
    this Mac until the privileged setup exists; scratch mode runs as the current user."""
    script_path = str(c.LOCAL_PROD_DIR / script)
    extra = list(args) + (["--dry-run"] if ctx.dry_run else [])
    envs = {"BILLIE_PROD_BASE": str(c.base())}
    for k in ("BILLIE_PROD_PG_PORT", "BILLIE_PROD_DB_NAME", "BILLIE_BACKUP_RETENTION_DAYS", "BILLIE_BACKUP_MIN_FREE_MB"):
        if os.environ.get(k):
            envs[k] = os.environ[k]
    if not c.is_default_base():
        return subprocess.run(["bash", script_path] + extra, env=dict(os.environ, **envs)).returncode
    # the service user cannot read the owner's checkout: use the deployed release
    script_path = str(c.base() / "current" / "ops" / "local-production" / script)
    sys.path.insert(0, str(c.LOCAL_PROD_DIR / "backup"))
    import bkcommon
    rec = bkcommon.recipient()
    envs["BILLIE_BACKUP_GPG_RECIPIENT"] = rec
    envs["GNUPGHOME"] = str(c.base() / "state" / "gnupg")
    envs["HOME"] = str(c.base() / "state")
    pre = ["sudo", "-n", "-u", c.SERVICE_USER]
    envargs = ["env"] + ["%s=%s" % kv for kv in envs.items()]
    if ctx.dry_run or not services.installed():
        ctx.say("%s+ %s" % ("(dry-run) " if ctx.dry_run else "(not set up; would run) ", " ".join(pre + envargs + ["bash", script_path] + extra)))
        return 0 if ctx.dry_run else 4
    if rec:
        pub = subprocess.run(["gpg", "--batch", "--export", rec], stdout=subprocess.PIPE).stdout
        subprocess.run(pre + ["mkdir", "-p", envs["GNUPGHOME"]], check=True)
        subprocess.run(pre + ["chmod", "700", envs["GNUPGHOME"]], check=True)
        subprocess.run(pre + envargs + ["gpg", "--batch", "--import"], input=pub, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return subprocess.run(pre + envargs + ["bash", script_path] + extra).returncode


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
