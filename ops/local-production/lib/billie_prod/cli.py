"""billie-production command line."""
from __future__ import annotations

import argparse
import os
import subprocess
import sys

from . import common as c
from . import backupctl, backupkey, dbcreds, deploy, doctor, portable, services

STUBS = {
}


def _agent(args, ctx):
    """Run agent/billie-agent with a python that has psycopg. Scratch base: as the current user. Installed: as the
    cluster account (_billiepg) from the deployed release, with $BASE/secrets/*.env parsed strictly like run-service."""
    cand = [os.environ.get("BILLIE_AGENT_PYTHON", ""), str(c.base() / "runtime" / "identity-venv" / "bin" / "python"),
            str(c.REPO_ROOT / "services" / "identity-api" / ".venv" / "bin" / "python")]
    if not c.is_default_base():
        py = next((p for p in cand if p and os.path.exists(p)), sys.executable)
        entry = str(c.LOCAL_PROD_DIR / "agent" / "billie-agent")
        if ctx.dry_run and args and args[0] not in ("failback", "status", "coordinator-status"):
            ctx.say("(dry-run) + %s -I %s %s" % (py, entry, " ".join(args)))
            return 0
        return subprocess.call([py, "-I", entry] + list(args))
    # Installed: the agent runs as the cluster account (_billiepg, socket peer auth, like the launchd service) from
    # the deployed release. Config files go through the same strict KEY=VALUE parser as run-service: nothing in
    # $BASE/secrets/*.env is ever evaluated by a shell.
    rel = c.current_link() / "ops" / "local-production"
    py = str(c.base() / "runtime" / "identity-venv" / "bin" / "python")
    script = ('shopt -s nullglob; envs=("$BILLIE_PROD_BASE"/secrets/*.env); if [ ${#envs[@]} -gt 0 ]; then ok=0; '
              'while IFS= read -r -d "" kv; do [ "$kv" = __BILLIE_ENV_OK__=1 ] && { ok=1; continue; }; export "$kv"; '
              'done < <("$2" -I "$1/lib/billie_prod/envfile.py" "${envs[@]}"); '
              '[ "$ok" = 1 ] || { echo "billie-production: configuration could not be parsed" >&2; exit 1; }; fi; '
              'shift; exec "$@"')
    cmd = ["sudo", "-n", "-u", c.PG_USER, "env", "BILLIE_PROD_BASE=%s" % c.base(), "HOME=%s" % (c.base() / "state"),
           "/bin/bash", "-c", script, "billie-agent", str(rel), py, "-I", str(rel / "agent" / "billie-agent")] + list(args)
    if not services.installed():
        ctx.say("(not set up; would run) + " + " ".join(cmd))
        return 4
    if ctx.dry_run and args and args[0] not in ("failback", "status", "coordinator-status"):
        ctx.say("(dry-run) + " + " ".join(cmd))
        return 0
    return subprocess.call(cmd)


def build_parser():
    p = argparse.ArgumentParser(prog="billie-production", description="Local-first Production control for BillieWeather")
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--dry-run", action="store_true", help="print what would happen, change nothing")
    common.add_argument("--json", action="store_true", help="machine-readable output")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("doctor", parents=[common], help="check hardware, tools and setup")
    d = sub.add_parser("deploy", parents=[common], help="install a commit into releases/ and switch current")
    d.add_argument("--sha", help="commit-ish (default HEAD)")
    d.add_argument("--from-dir", help="prepared release directory <40-hex>/ with a RELEASE file (release/compose.py output); --sha is ignored")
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
    of = sub.add_parser("offsite", parents=[common], help="offsite copy of daily ciphertext: run [--backup] | status | install-agent | uninstall-agent")
    of.add_argument("rest", nargs=argparse.REMAINDER)
    rs = sub.add_parser("restore", parents=[common], help="restore a backup into a NEW database")
    rs.add_argument("rest", nargs=argparse.REMAINDER)
    dv = sub.add_parser("dev-db", parents=[common], help="Dev/Test/campaign database tooling")
    dv.add_argument("rest", nargs=argparse.REMAINDER)
    dc = sub.add_parser("db-credentials", parents=[common], help="write per-role libpq password files (owner) and set SCRAM verifiers")
    dc.add_argument("--rotate", action="store_true", help="generate new passwords instead of reusing existing files")
    bkk = sub.add_parser("backup-key", parents=[common], help="give the cluster/agent account the backup PUBLIC key (keyring + secrets/backup.env) so scheduled backups encrypt")
    bkk.add_argument("--recipient", help="GPG recipient (default: BILLIE_BACKUP_GPG_RECIPIENT or ~/.billieweather-backup/config)")
    portable.add_parsers(sub, common)
    sy = sub.add_parser("sync", parents=[common], help="Neon standby applier: setup | run-once | status | verify | drop-slot | agent")
    sy.add_argument("action", nargs="?", default="agent")
    fo = sub.add_parser("failover", parents=[common], help="coordinator / write-lease state (planned handover is not implemented)")
    fo.add_argument("--status", action="store_true", help="coordinator status (HMAC GET) and the local agent state")
    fo.add_argument("--local", action="store_true", help="local agent state only (no network)")
    fb = sub.add_parser("failback", parents=[common], help="reconcile Cloud writes back to local (mode failback only)")
    fb.add_argument("--allow-missing-fence", action="store_true", help="Neon has no write_fence table: wait out Cloud requests")
    fb.add_argument("--drain-s", type=int, default=310)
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
    if cmd in portable.COMMANDS:
        return portable.dispatch(cmd, ctx, args)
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
        return backupctl.backup(args.rest, ctx)
    if cmd == "offsite":
        return subprocess.call([sys.executable, str(c.LOCAL_PROD_DIR / "offsite" / "offsite.py")] + (args.rest or ["status"]))
    if cmd == "restore":
        return backupctl.restore(args.rest, ctx)
    if cmd == "db-credentials":
        return dbcreds.run(ctx, args)
    if cmd == "backup-key":
        return backupkey.run(ctx, args)
    if cmd == "sync":
        if args.action == "agent":
            return _agent(["status"], ctx)
        if args.action not in ("setup", "run-once", "status", "verify", "drop-slot"):
            print("billie-production sync: unknown action %s" % args.action, file=sys.stderr)
            return 2
        return _agent(["sync", args.action], ctx)
    if cmd == "failover":
        if args.local:
            return _agent(["status"], ctx)
        if args.status:
            rc = _agent(["coordinator-status"], ctx)
            _agent(["status"], ctx)
            return rc
        print("billie-production failover: automatic failover is decided by the edge coordinator; use --status. "
              "Planned handover without the 5-minute wait is not implemented.", file=sys.stderr)
        return 3
    if cmd == "failback":
        extra = ["--dry-run"] if ctx.dry_run else []
        if args.allow_missing_fence:
            extra.append("--allow-missing-fence")
        return _agent(["failback"] + extra + ["--drain-s", str(args.drain_s)], ctx)
    if cmd == "dev-db":
        for cand in ("devdb/billie-dev-db", "devdb/bin/billie-dev-db"):
            if (c.LOCAL_PROD_DIR / cand).exists():
                return subprocess.call(["bash", str(c.LOCAL_PROD_DIR / cand)] + args.rest)
        print("billie-production dev-db: not yet implemented (workstream W6b: ops/local-production/devdb)", file=sys.stderr)
        return 3
    return 2
