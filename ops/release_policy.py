#!/usr/bin/env python3
"""BillieWeather release classification by actual database impact (docs/operations/RELEASE_POLICY.md).

  classify COMMIT [--base SHA] [--audit DIR] [--json]
      Print "database" or "application" for a release commit, with the reasons. The base is the most recent
      commit that passed the Production `deploy` (or `verify-deploy`) gate with Cloud Run Production evidence
      (from the release audit folder) and is an ancestor of COMMIT, unless --base is given. Without a usable base the release is classified "database".
  recovery-evidence [--backups DIR] [--max-age-days N]
      Print the newest backup whose full-restore verification and restore rehearsal both passed, if it is
      recent enough to stand in for a new rehearsal of an application release (JSON on success, exit 1 if none).

Classes:
  database     the diff from the base touches a schema, migration, data, grant, database procedure or storage
               path (DATABASE_PATTERNS). It requires a fresh encrypted backup AND a full restore rehearsal.
  application  everything else: documentation, UI, localization, legal policy, application configuration and
               code that does not change schemas or stored data. It still takes a fresh encrypted backup (no
               decryption, so no GPG unlock) and a Neon restore point, but reuses recent verified recovery
               evidence instead of a new restore rehearsal. release_db.py's migrate gate independently refuses an
               application release that would apply any Rails or Identity migration.
"""
from __future__ import annotations

import argparse
import datetime
import fnmatch
import json
import os
from pathlib import Path
import re
import subprocess
import sys

def release_repository(root):
    """The git repository for history and refs: the checkout these tools are in. When ops/release.sh runs them from
    its commit-pinned export (which has no .git), the repository the export came from (BILLIE_RELEASE_REPO, set by
    release.sh). The variable is ignored inside a checkout, so it cannot point a normal run at another repository."""
    root = Path(root)
    other = os.environ.get("BILLIE_RELEASE_REPO", "")
    return Path(other) if other and not (root / ".git").exists() else root


ROOT = release_repository(Path(__file__).resolve().parents[1])  # used for git only

# Any changed path matching one of these makes the release a database release. Keep this list conservative:
# a false "database" costs one rehearsal, a false "application" would skip one that was needed. Release tooling
# itself (ops/release_db.py, ops/release.sh) is not listed: an application release never runs a migration,
# because release_db.py's migrate gate refuses one whose commit has a migration the database lacks.
DATABASE_PATTERNS = (
    "db/migrate/*",
    "db/schema.rb",
    "db/structure.sql",
    "db/seeds.rb",
    "db/seeds/*",
    "db/data/*",
    "services/identity-api/identity_api/migrations/*",
    "services/identity-api/identity_api/db.py",
    "ops/neon-release-provision.sql",
    "ops/cloud-run/runtime-grants.sql",
    "ops/cloud-run/check-grants.sh",
    "bin/billie-release",
    "lib/billie_database_target.rb",
    "config/database.yml",
    "config/storage.yml",
    "config/initializers/*encryption*",
    "config/initializers/active_storage*",
)

RECOVERY_MAX_AGE_DAYS = 7


def git(*args: str) -> str:
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True)


def is_database_path(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, pattern) for pattern in DATABASE_PATTERNS)


# Same prefix as PRODUCTION_DEPLOY_EVIDENCE in ops/release.sh: only a deploy (or verify-deploy) that verified the
# Cloud Run Production serving line counts. A Render-era deploy, a private candidate or any other passed `deploy`
# line without that evidence is not proof of what Production runs, so it never becomes the base.
PRODUCTION_DEPLOY_EVIDENCE = "Cloud Run Production "
BASELINE_STAGES = ("deploy", "verify-deploy")


def is_production_deploy(event: dict) -> bool:
    return (event.get("stage") in BASELINE_STAGES and event.get("result") == "passed"
            and str(event.get("evidence", "")).startswith(PRODUCTION_DEPLOY_EVIDENCE))


def deployed_base(commit: str, audit: Path) -> str | None:
    """The newest commit with a passed, Cloud Run-verified Production deploy (or verify-deploy) gate that is an
    ancestor of `commit`."""
    best: tuple[str, str] | None = None
    if not audit.is_dir():
        return None
    for folder in audit.iterdir():
        gates = folder / "gates.jsonl"
        if not re.fullmatch(r"[0-9a-f]{40}", folder.name) or not gates.is_file():
            continue
        for line in gates.read_text().splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if isinstance(event, dict) and is_production_deploy(event):
                at = str(event.get("at", ""))
                if best is None or at > best[0]:
                    if subprocess.run(["git", "merge-base", "--is-ancestor", folder.name, commit], cwd=ROOT).returncode == 0:
                        best = (at, folder.name)
    return best[1] if best else None


def classify(commit: str, base: str | None, audit: Path) -> dict:
    commit = git("rev-parse", "--verify", f"{commit}^{{commit}}").strip()
    if base is None:
        base = deployed_base(commit, audit)
    if base is None:
        return {"commit": commit, "base": None, "class": "database",
                "reasons": ["no earlier Production deploy recorded for an ancestor of this commit"]}
    base = git("rev-parse", "--verify", f"{base}^{{commit}}").strip()
    if subprocess.run(["git", "merge-base", "--is-ancestor", base, commit], cwd=ROOT).returncode:
        return {"commit": commit, "base": base, "class": "database", "reasons": ["the base is not an ancestor of the commit"]}
    changed = [line for line in git("diff", "--name-only", "--no-renames", base, commit).splitlines() if line]
    reasons = [path for path in changed if is_database_path(path)]
    return {"commit": commit, "base": base, "class": "database" if reasons else "application",
            "reasons": reasons, "changed_files": len(changed)}


def parse_time(value: str) -> datetime.datetime:
    return datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))


def recovery_evidence(backups: Path, max_age_days: int, now: datetime.datetime | None = None) -> dict | None:
    """The newest backup with passed full-restore verification and a passed rehearsal, within the age limit."""
    now = now or datetime.datetime.now(datetime.timezone.utc)
    best = None
    for verified in backups.glob("production-*.dump*.verified.json"):
        backup = Path(str(verified)[: -len(".verified.json")])
        try:
            report = json.loads(verified.read_text())
        except ValueError:
            continue
        if report.get("result") != "passed" or not backup.is_file():
            continue
        rehearsals = []
        for path in backup.parent.glob(backup.name + ".rehearsal-*.json"):
            try:
                rehearsal = json.loads(path.read_text())
            except ValueError:
                continue
            # Only real restore rehearsals count; an application release's "not required" record never does.
            if rehearsal.get("result") == "passed" and rehearsal.get("mode", "restore") == "restore":
                rehearsals.append(path)
        if not rehearsals:
            continue
        verified_at = parse_time(report["verified_at"])
        if now - verified_at > datetime.timedelta(days=max_age_days):
            continue
        if best is None or verified_at > best[0]:
            best = (verified_at, backup, report, sorted(rehearsals)[-1])
    if best is None:
        return None
    verified_at, backup, report, rehearsal = best
    return {"backup": str(backup), "verified_at": report["verified_at"], "backup_sha256": report.get("backup_sha256"),
            "rows": report.get("rows"), "rails_migrations": report.get("rails_migrations"), "rehearsal": str(rehearsal),
            "age_hours": round((now - verified_at).total_seconds() / 3600, 1)}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    c = sub.add_parser("classify")
    c.add_argument("commit")
    c.add_argument("--base")
    c.add_argument("--audit", type=Path, default=Path(os.environ.get("BILLIE_RELEASE_AUDIT", Path.home() / "BillieWeather-Releases/audit")))
    c.add_argument("--json", action="store_true")
    r = sub.add_parser("recovery-evidence")
    r.add_argument("--backups", type=Path, default=Path(os.environ.get("BILLIE_RELEASE_BACKUPS", Path.home() / "BillieWeather-Backups/production")))
    r.add_argument("--max-age-days", type=int, default=RECOVERY_MAX_AGE_DAYS)
    args = parser.parse_args()
    if args.command == "classify":
        result = classify(args.commit, args.base, args.audit)
        if args.json:
            print(json.dumps(result))
        else:
            base = result["base"][:12] if result["base"] else "none"
            why = ", ".join(result["reasons"][:8]) or "no database paths changed"
            print(f"{result['class']} release (base {base}): {why}")
        return 0
    evidence = recovery_evidence(args.backups, args.max_age_days)
    if evidence is None:
        print(f"no verified and rehearsed backup in the last {args.max_age_days} days", file=sys.stderr)
        return 1
    print(json.dumps(evidence))
    return 0


if __name__ == "__main__":
    sys.exit(main())
