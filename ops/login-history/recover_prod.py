#!/usr/bin/env python3
"""Recover earlier sign-ins into Production login_events (docs/operations/LOGIN_HISTORY.md).

  python3 ops/login-history/recover_prod.py <40-hex released commit> --scratch DIR [--since ISO8601] [--apply]

A Production data operation: run it only on an explicit owner instruction, after the release that created
login_events. Rails runs from a `git archive` snapshot of the released commit with the same pinned Production
connection the migrate gate uses (owner role, direct endpoint, verify-full, database marker check), so it can only
reach the pinned Production database. Steps: windows (times only) -> Cloud Logging export (read-only) -> recovery dry
run -> with --apply, the import. Prints counts only. The evidence file holds client IPs; it is written 0600 in DIR
and deleted at the end.
"""
from __future__ import annotations

import argparse
import json
import os
import secrets
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import quote

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import release_db as r  # noqa: E402


def rails(source: Path, env: dict, *args: str) -> dict:
    out = subprocess.run([str(source / "bin/rails"), *args], cwd=source, env=env, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, check=False)
    lines = out.stdout.decode(errors="replace").strip().splitlines()
    if out.returncode:
        raise r.OperationError("rails " + args[0] + " failed: " + " / ".join(
            __import__("re").sub(r"postgres(ql)?://\S+", "<url>", line) for line in lines[-5:]))
    return json.loads(lines[-1])


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("commit")
    parser.add_argument("--scratch", required=True)
    parser.add_argument("--since")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    scratch = Path(args.scratch)
    scratch.mkdir(mode=0o700, exist_ok=True)
    windows, evidence = scratch / "windows.json", scratch / "evidence.json"
    with tempfile.TemporaryDirectory(prefix="billie-login-recovery.") as work:
        source = r.snapshot(args.commit, Path(work) / "src")
        env = r.ruby_env(os.environ, source)
        env.update({"BILLIE_DB_ENV": "production", "BILLIE_DB_HOST": r.PROD_DIRECT_HOST, "BILLIE_DB_NAME": r.PROD_DB,
                    "BILLIE_DB_TARGET_ID": r.PROD_TARGET, "RAILS_ENV": "production", "RAILS_LOG_LEVEL": "warn",
                    "BILLIE_SECRET_KEY_BASE": secrets.token_hex(64),
                    "DATABASE_URL": r.production_url().replace("sslrootcert=system", "sslrootcert=" + quote(r.certificates(), safe=""))})
        subprocess.run(["bundle", "check"], cwd=source, env=env, stdout=subprocess.DEVNULL, check=True)
        try:
            print(json.dumps({"windows": rails(source, env, "billie:login_history:windows", f"OUT={windows}")}))
            export = [sys.executable, "-I", str(HERE / "export_cloud_logging.py"), "--windows", str(windows), "--out", str(evidence)]
            if args.since:
                export += ["--since", args.since]
            subprocess.run(export, check=True)
            print(json.dumps({"dry_run": rails(source, env, "billie:login_history:recover", f"EVIDENCE={evidence}")}))
            if args.apply:
                print(json.dumps({"applied": rails(source, env, "billie:login_history:recover", f"EVIDENCE={evidence}", "APPLY=1")}))
        finally:
            for path in (windows, evidence):
                path.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
