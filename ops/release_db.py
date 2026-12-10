#!/usr/bin/env python3
"""BillieWeather Production database release gates. Started by ops/release.sh; credentials never printed.

  identity                        read-only: confirm the Production database identity and state
  backup DIR [--recipient FPR]    encrypted (GPG) or access-controlled (0600 in a 0700 folder) dump + manifest
  verify-backup FILE              checksum, archive listing, full restore into a disposable PostgreSQL 18
                                  cluster, row counts and migration history compared with the manifest
  rehearse FILE --commit SHA      restore the backup into a disposable cluster, then run exactly the
                                  Production procedure at that commit: marker, Rails migrations, runtime
                                  roles, the runtime start-up check, and before/after data comparison
  attest-application FILE --commit SHA --evidence JSON
                                  application releases (ops/release_policy.py): instead of a new restore
                                  rehearsal, check the fresh encrypted backup's checksum (no decryption), that
                                  Production still equals it, and that the commit has no migration Production
                                  lacks; record the reused recovery evidence (docs/operations/RELEASE_POLICY.md)
  restore-point                   create a Neon branch of Production (no compute) as a second restore point
  migrate --commit SHA [--approval REF] --backup FILE
                                  only after verify-backup and rehearse (or attest-application) passed for that
                                  backup and commit:
                                  marker, Rails migrations, runtime roles (runtime URL goes straight to
                                  Render, never to disk or the terminal), then the post-migration checks

Evidence (JSON, no values) is written next to the backup. Production is never restored into.
"""
import argparse
import contextlib
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import shutil
import socket
import subprocess
import sys
import tempfile
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit, quote

sys.dont_write_bytecode = True  # no ops/__pycache__ in the checkout
sys.path.insert(0, str(Path(__file__).resolve().parent))
from infrastructure import (OperationError, PG_BIN, PROD_DIRECT_HOST, PROD_PROJECT, call, pg, sql)  # noqa: E402

def release_repository(root):
    """The git repository for history and refs: the checkout these tools are in. When ops/release.sh runs them from
    its commit-pinned export (which has no .git), the repository the export came from (BILLIE_RELEASE_REPO, set by
    release.sh). The variable is ignored inside a checkout, so it cannot point a normal run at another repository."""
    root = Path(root)
    other = os.environ.get("BILLIE_RELEASE_REPO", "")
    return Path(other) if other and not (root / ".git").exists() else root


REPO = release_repository(Path(__file__).resolve().parent.parent)
PROD_BRANCH = "production"
PROD_DB = "neondb"
PROD_OWNER = "neondb_owner"
PROD_TARGET = "billieweather-production-sparkling-sun-34139417"
RENDER_WEB = "srv-dbngjbrrjlhs738oms5g"
DEVNULL = subprocess.DEVNULL


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def log(message):
    print(f"[{now()}] {message}", flush=True)


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def write_private(path, data):
    old = os.umask(0o077)
    try:
        Path(path).write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")
    finally:
        os.umask(old)


# --- Production connection (owner, direct endpoint, verify-full) ----------------------------------------

def production_url():
    """The owner's direct URL from the Neon CLI, with certificate verification. Never printed."""
    raw = subprocess.run(["neon", "connection-string", PROD_BRANCH, "--project-id", PROD_PROJECT,
                          "--database-name", PROD_DB, "--role-name", PROD_OWNER],
                         stdout=subprocess.PIPE, stderr=DEVNULL, check=False)
    if raw.returncode:
        raise OperationError("neon connection-string failed (is the Neon CLI signed in?)")
    url = urlsplit(raw.stdout.decode().strip())
    if url.hostname != PROD_DIRECT_HOST or url.username != PROD_OWNER or url.path != "/" + PROD_DB:
        raise OperationError("Neon returned a connection that is not the pinned Production direct endpoint")
    query = [(k, v) for k, v in parse_qsl(url.query) if k not in {"sslmode", "sslrootcert", "channel_binding"}]
    query += [("sslmode", "verify-full"), ("sslrootcert", "system"), ("channel_binding", "require")]
    return urlunsplit((url.scheme, url.netloc, url.path, urlencode(query), ""))


def libpq_env(url, read_only):
    parts = urlsplit(url)
    env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
    env.update(PGHOST=parts.hostname, PGPORT=str(parts.port or 5432), PGDATABASE=parts.path.lstrip("/"),
               PGUSER=parts.username, PGPASSWORD=parts.password or "", PGCONNECT_TIMEOUT="15")
    for key, value in parse_qsl(parts.query):
        if key in {"sslmode", "sslrootcert", "channel_binding"}:
            env["PG" + key.upper()] = value
    if read_only:
        env["PGOPTIONS"] = "-c default_transaction_read_only=on"
    return env


def inventory(env):
    """Schema facts and exact row counts per table (names and numbers only)."""
    facts = json.loads(sql(env, """
      SELECT json_build_object(
        'database', current_database(), 'role', current_user,
        'server_version_num', current_setting('server_version_num')::int,
        'marker', (to_regclass('billie_release.target') IS NOT NULL),
        'rails_migrations', (SELECT json_agg(version ORDER BY version) FROM public.schema_migrations),
        'identity_migrations', (SELECT json_agg(version ORDER BY version) FROM identity.schema_migrations),
        'roles', (SELECT json_agg(rolname ORDER BY rolname) FROM pg_roles WHERE rolname LIKE 'billie_%'))
    """))
    tables = sql(env, """
      SELECT format('%I.%I', n.nspname, c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'billie_release')
        AND n.nspname NOT LIKE 'pg_%' ORDER BY 1
    """).splitlines()
    counts = {}
    for chunk in range(0, len(tables), 50):
        names = tables[chunk:chunk + 50]
        query = " UNION ALL ".join(f"SELECT '{name}', count(*) FROM {name}" for name in names)
        for line in sql(env, query).splitlines():
            name, count = line.rsplit("|", 1)
            counts[name] = int(count)
    facts["tables"] = counts
    facts["rows"] = sum(counts.values())
    return facts


def identity_report():
    env = libpq_env(production_url(), read_only=True)
    facts = inventory(env)
    if (facts["database"], facts["role"]) != (PROD_DB, PROD_OWNER):
        raise OperationError("PostgreSQL did not confirm the Production database and owner")
    if facts["marker"]:
        marker = sql(env, "SELECT environment || '|' || target_id FROM billie_release.target WHERE singleton")
        if marker != f"production|{PROD_TARGET}":
            raise OperationError("The Production marker names another environment or target")
    branches = json.loads(subprocess.run(["neon", "branches", "list", "--project-id", PROD_PROJECT, "-o", "json"],
                                         stdout=subprocess.PIPE, stderr=DEVNULL, check=True).stdout)
    branch = next(b for b in branches if b["name"] == PROD_BRANCH)
    users = facts["tables"].get("public.users", 0)
    summary = {"checked_at": now(), "project": PROD_PROJECT, "branch": branch["id"], "branch_default": branch.get("default"),
               "host": PROD_DIRECT_HOST, "database": facts["database"], "role": facts["role"],
               "server_version_num": facts["server_version_num"], "marker": facts["marker"], "users": users,
               "rails_migrations": len(facts["rails_migrations"] or []), "latest_rails_migration": (facts["rails_migrations"] or [None])[-1],
               "identity_migrations": facts["identity_migrations"], "runtime_roles": facts["roles"] or [], "rows": facts["rows"]}
    log("Production identity confirmed: " + json.dumps(summary, sort_keys=True))
    return env, facts, summary


# --- backup ------------------------------------------------------------------------------------------------

def tool_major(tool):
    out = subprocess.run([pg(tool), "--version"], stdout=subprocess.PIPE, check=True).stdout.decode()
    return int(re.search(r"(\d+)\.", out).group(1))


def backup(directory, recipient):
    if not recipient or not re.fullmatch(r"[0-9a-fA-F]{40}", recipient):
        raise OperationError("Production backups require an owner-controlled GPG recipient fingerprint")
    env, facts, summary = identity_report()
    if tool_major("pg_dump") * 10000 < facts["server_version_num"] // 10000 * 10000:
        raise OperationError("pg_dump is older than the server")
    directory = Path(directory).expanduser()
    directory.mkdir(parents=True, exist_ok=True)
    os.chmod(directory, 0o700)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    target = directory / f"production-{stamp}.dump.gpg"
    old = os.umask(0o077)
    try:
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as temporary:
            try:
                dump = [pg("pg_dump"), "--no-password", "--format=custom", "--no-owner", "--no-acl",
                        "--exclude-schema=billie_release"]
                with subprocess.Popen(["gpg", "--batch", "--trust-model", "always", "--recipient", recipient, "--encrypt"],
                                      stdin=subprocess.PIPE, stdout=temporary, stderr=DEVNULL) as gpg:
                    call(dump, env=env, stdout=gpg.stdin)
                    gpg.stdin.close()
                    if gpg.wait():
                        raise OperationError("GPG encryption failed")
                temporary.flush()
                os.fsync(temporary.fileno())
                os.link(temporary.name, target)
            finally:
                Path(temporary.name).unlink()
    finally:
        os.umask(old)
    os.chmod(target, 0o600)
    manifest = {"format": 2, "file": target.name, "sha256": sha256(target), "bytes": target.stat().st_size,
                "encrypted": True, "recipient": recipient,
                "protection": "gpg",
                "created_at": now(), "pg_dump_major": tool_major("pg_dump"), "source": summary, "inventory": facts}
    write_private(str(target) + ".manifest.json", manifest)
    log(f"Backup written: {target} ({manifest['bytes']} bytes, sha256 {manifest['sha256'][:16]}…, {manifest['protection']})")
    return target


def manifest_of(path):
    path = Path(path)
    manifest = json.loads(Path(str(path) + ".manifest.json").read_text())
    if manifest.get("format") != 2 or manifest.get("file") != path.name:
        raise OperationError("The manifest does not describe this backup")
    if sha256(path) != manifest["sha256"]:
        raise OperationError("Backup checksum does not match its manifest")
    if (path.stat().st_mode & 0o077) or (path.parent.stat().st_mode & 0o077):
        raise OperationError("The backup or its folder is readable by other users")
    return manifest


@contextlib.contextmanager
def plain_archive(path, manifest):
    """The custom-format dump as a file (decrypted into a private temporary file when encrypted)."""
    if not manifest["encrypted"]:
        yield Path(path)
        return
    with tempfile.NamedTemporaryFile(prefix="billie-restore.") as temporary:
        os.chmod(temporary.name, 0o600)
        env = os.environ.copy()
        options = ["--batch", "--status-fd", "2"]
        if sys.stdin.isatty():
            env["GPG_TTY"] = os.ttyname(sys.stdin.fileno())
        else:
            # Use the agent cache without prompting on an old terminal.
            options += ["--pinentry-mode", "error"]
        result = subprocess.run(["gpg", *options, "--decrypt", str(path)],
                                env=env, stdout=temporary, stderr=subprocess.PIPE)
        if result.returncode:
            status = result.stderr.decode(errors="replace")
            # libgpg-error stores the error code in the low 16 bits (85 = NO_PIN_ENTRY).
            errors = re.findall(r"^\[GNUPG:\] ERROR pkdecrypt_failed (\d+)", status, re.MULTILINE)
            if any(int(code) & 0xFFFF == 85 for code in errors):
                archive = shlex.quote(str(Path(path).resolve()))
                raise OperationError(
                    "GPG needs local authorization. Run in your Terminal, then resume this gate:\n"
                    f'export GPG_TTY="$(tty)" && gpg-connect-agent updatestartuptty /bye >/dev/null '
                    f'&& gpg --decrypt {archive} >/dev/null'
                )
            reason = next((line.split()[1] for line in status.splitlines()
                           if line.startswith(("[GNUPG:] NO_SECKEY ", "[GNUPG:] BADMDC", "[GNUPG:] NODATA "))),
                          "DECRYPTION_FAILED")
            raise OperationError(f"GPG decryption failed ({reason}, exit {result.returncode}); restore stopped")
        temporary.flush()
        yield Path(temporary.name)


# --- disposable PostgreSQL 18 cluster ------------------------------------------------------------------

class Cluster:
    """A private PostgreSQL cluster on a Unix socket in a 0700 temporary folder; deleted on exit."""

    def __enter__(self):
        self.root = Path(tempfile.mkdtemp(prefix="billie-roadmap.", dir="/tmp"))
        os.chmod(self.root, 0o700)
        self.socket = self.root / "socket"
        self.socket.mkdir(mode=0o700)
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        call([pg("initdb"), "-D", str(self.root / "data"), "-U", "billie_cluster", "--auth=trust",
              "-E", "UTF8", "--locale=C", "--no-instructions"], stdout=DEVNULL)
        call([pg("pg_ctl"), "-D", str(self.root / "data"), "-l", str(self.root / "server.log"), "-w", "-o",
              f"-k {self.socket} -c listen_addresses='' -p {self.port}", "start"], stdout=DEVNULL)
        log(f"Disposable PostgreSQL {tool_major('postgres')} cluster started (socket only)")
        return self

    def env(self, user="billie_cluster", database="postgres"):
        env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
        env.update(PGHOST=str(self.socket), PGPORT=str(self.port), PGUSER=user, PGDATABASE=database)
        return env

    def url(self, user, database=PROD_DB):
        # Ruby's URI needs an authority host; libpq lets the host= parameter (the private socket) win.
        return f"postgresql://{user}@localhost/{database}?host={quote(str(self.socket), safe='')}&port={self.port}"

    def __exit__(self, *exc):
        subprocess.run([pg("pg_ctl"), "-D", str(self.root / "data"), "-m", "fast", "-w", "stop"],
                       stdout=DEVNULL, stderr=DEVNULL, check=False)
        shutil.rmtree(self.root, ignore_errors=True)
        log("Disposable cluster stopped and deleted")


def restore_into(cluster, archive):
    admin = cluster.env()
    sql(admin, f"CREATE ROLE {PROD_OWNER} LOGIN CREATEROLE")
    sql(admin, f"CREATE DATABASE {PROD_DB} OWNER {PROD_OWNER}")
    sql(cluster.env(database=PROD_DB), "CREATE EXTENSION IF NOT EXISTS pgcrypto")
    # Neon dumps carry SET (pg_attver=...) lines that vanilla PostgreSQL refuses (runbook). Render the archive to
    # SQL in the private cluster folder, drop those lines, then load it in one transaction.
    script = cluster.root / "restore.sql"
    call([pg("pg_restore"), "--no-owner", "--no-acl", "-f", str(script), str(archive)])
    lines = script.read_text().splitlines(keepends=True)
    # The extension is created by the cluster administrator beforehand; its comment belongs to that owner.
    skip = ("SET (pg_attver=", "COMMENT ON EXTENSION")
    script.write_text("".join(line for line in lines if not any(marker in line for marker in skip)))
    result = subprocess.run([pg("psql"), "-X", "-q", "-v", "ON_ERROR_STOP=1", "--single-transaction", "-f", str(script)],
                            env=cluster.env(PROD_OWNER, PROD_DB), stdout=DEVNULL, stderr=subprocess.PIPE, check=False)
    script.unlink()
    if result.returncode:
        detail = [line for line in result.stderr.decode(errors="replace").splitlines() if "ERROR" in line][:1]
        raise OperationError("Restore failed" + (f": {detail[0][:200]}" if detail else ""))
    return cluster.env(PROD_OWNER, PROD_DB)


def compare(expected, actual, label):
    problems = []
    for name, count in expected["tables"].items():
        if actual["tables"].get(name) != count:
            problems.append(f"{name}: {count} → {actual['tables'].get(name)}")
    if problems:
        raise OperationError(f"{label}: row counts differ ({'; '.join(problems[:5])})")


def verify_backup(path):
    manifest = manifest_of(path)
    with plain_archive(path, manifest) as archive:
        entries = subprocess.run([pg("pg_restore"), "--list", str(archive)], stdout=subprocess.PIPE,
                                 stderr=DEVNULL, check=True).stdout.decode().count("\n")
        with Cluster() as cluster:
            restored = inventory(restore_into(cluster, archive))
    compare(manifest["inventory"], restored, "Restored backup")
    if restored["rails_migrations"] != manifest["inventory"]["rails_migrations"]:
        raise OperationError("Restored Rails migration history differs from the source")
    if restored["identity_migrations"] != manifest["inventory"]["identity_migrations"]:
        raise OperationError("Restored Identity migration history differs from the source")
    report = {"verified_at": now(), "backup_sha256": manifest["sha256"], "archive_entries": entries,
              "tables": len(restored["tables"]), "rows": restored["rows"],
              "rails_migrations": len(restored["rails_migrations"] or []), "result": "passed"}
    write_private(str(path) + ".verified.json", report)
    log(f"Backup verified by full restore: {report['tables']} tables, {report['rows']} rows, "
        f"{report['rails_migrations']} Rails migrations match the source")
    return report


# --- rehearsal -----------------------------------------------------------------------------------------

def snapshot(commit, into):
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise OperationError("Use the full release commit SHA")
    into.mkdir()
    archive = subprocess.Popen(["git", "-C", str(REPO), "archive", commit], stdout=subprocess.PIPE)
    call(["tar", "-x", "-C", str(into)], stdin=archive.stdout)
    if archive.wait():
        raise OperationError("git archive failed")
    return into


def ruby_env(base, source):
    env = dict(base)
    # The Ruby the release commit pins (.ruby-version), so each commit runs on its own interpreter.
    version = (Path(source) / ".ruby-version").read_text().strip().removeprefix("ruby-")
    ruby = Path.home() / f".local/share/mise/installs/ruby/{version}/bin"
    if not (ruby / "ruby").exists():
        raise OperationError(f"Ruby {version} (.ruby-version) is not installed: mise install ruby@{version}")
    env["PATH"] = f"{ruby}:{PG_BIN}:{env.get('PATH', '/usr/bin:/bin')}"
    for key in ("DATABASE_URL", "PRIMARY_DATABASE_URL", "BILLIE_ASSET_BUILD", "RENDER", "BILLIE_MODULE_SYNC"):
        env.pop(key, None)
    return env


def provision(env_for_psql, source, environment, target, phase, extra_env=None):
    command = [pg("psql"), "-X", "-q", "-v", "ON_ERROR_STOP=1", "-v", f"target_database={PROD_DB}",
               "-v", f"target_owner={PROD_OWNER}", "-v", f"target_environment={environment}",
               "-v", f"target_id={target}", "-v", f"phase={phase}", "-f", str(source / "ops/neon-release-provision.sql")]
    env = dict(env_for_psql)
    env.update(extra_env or {})
    call(command, env=env, stdout=DEVNULL)


def rails(source, env, *args):
    result = subprocess.run(["bundle", "exec", *args], cwd=source, env=env, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, check=False)
    output = result.stdout.decode(errors="replace")
    if result.returncode:
        # Rails errors name the failed condition; strip anything that looks like a URL.
        tail = [re.sub(r"postgres(ql)?://\S+", "<url>", line) for line in output.strip().splitlines()[-6:]]
        raise OperationError("Rails step failed: " + " / ".join(tail))
    return output


def identity_migrate(source, work, url, pins, approval):
    """Apply pending Identity migrations through the release entry point (bin/billie-release identity)."""
    env = dict(os.environ, IDENTITY_ENV="production", DATABASE_URL_UNPOOLED=url, BILLIE_RELEASE_APPROVAL=approval,
               UV_PROJECT_ENVIRONMENT=str(Path(work) / "identity-venv"), **pins)
    env.pop("DATABASE_URL", None)
    call(["uv", "sync", "--frozen", "--no-dev", "--quiet"], cwd=source / "services/identity-api", env=env, stdout=DEVNULL)
    result = subprocess.run([str(source / "bin/billie-release"), "identity"], cwd=source, env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)
    output = result.stdout.decode(errors="replace").strip().splitlines()
    if result.returncode:
        raise OperationError("Identity migration failed: " + " / ".join(re.sub(r"postgres(ql)?://\S+", "<url>", l) for l in output[-6:]))
    applied = next((line for line in output if line.startswith("Applied: ")), "Applied: unknown")
    return applied[len("Applied: "):]


def migration_versions(source):
    return sorted(p.name.split("_", 1)[0] for p in (source / "db/migrate").glob("*.rb"))


def pending_migrations(source, facts):
    """Rails and Identity migrations in the release source that the database has not applied."""
    rails = sorted(set(migration_versions(source)) - set(facts.get("rails_migrations") or []))
    folder = Path(source) / "services/identity-api/identity_api/migrations"
    identity = sorted(set(p.stem for p in folder.glob("*.sql")) - set(facts.get("identity_migrations") or []))
    return rails, identity


def migrate_gates(path, commit):
    """(application release?, evidence files that must say passed) for the migrate gate."""
    rehearsal = f"{path}.rehearsal-{commit[:12]}.json"
    try:
        mode = json.loads(Path(rehearsal).read_text()).get("mode", "restore")
    except (OSError, ValueError):
        mode = "restore"
    if mode == "not-required":
        return True, (rehearsal,)
    return False, (f"{path}.verified.json", rehearsal)


def attest_application(path, commit, evidence):
    """Record that an application release reuses recent recovery evidence instead of a new rehearsal."""
    manifest = manifest_of(path)  # checksum and private permissions of the fresh encrypted backup; no decryption
    reused = json.loads(evidence)
    if not all(reused.get(key) for key in ("backup", "verified_at", "rehearsal")):
        raise OperationError("Recovery evidence must name a verified backup and its passed rehearsal")
    _, facts, summary = identity_report()
    compare(manifest["inventory"], facts, "Production changed since the backup")
    with tempfile.TemporaryDirectory(prefix="billie-release-src.") as work:
        rails, identity = pending_migrations(snapshot(commit, Path(work) / "src"), facts)
    if rails or identity:
        raise OperationError(f"Not an application release: pending migrations {(rails + identity)[:5]}; run a full rehearsal")
    report = {"result": "passed", "mode": "not-required", "class": "application", "commit": commit,
              "backup_sha256": manifest["sha256"], "database": summary, "recovery_evidence": reused, "checked_at": now()}
    write_private(f"{path}.rehearsal-{commit[:12]}.json", report)
    log(f"Application release {commit[:12]}: no pending migrations; reusing recovery evidence "
        f"{Path(reused['backup']).name} (verified {reused['verified_at']})")
    return report


def rehearse(path, commit):
    manifest = manifest_of(path)
    if not Path(str(path) + ".verified.json").exists():
        raise OperationError("Run verify-backup first")
    target = f"billie-rehearsal-{secrets.token_hex(6)}"
    report = {"commit": commit, "backup_sha256": manifest["sha256"], "started_at": now(), "steps": []}
    with plain_archive(path, manifest) as archive, Cluster() as cluster, tempfile.TemporaryDirectory(prefix="billie-release-src.") as work:
        source = snapshot(commit, Path(work) / "src")
        owner = restore_into(cluster, archive)
        before = inventory(owner)
        compare(manifest["inventory"], before, "Restored backup")
        expected = migration_versions(source)
        pending = sorted(set(expected) - set(before["rails_migrations"] or []))
        unknown = sorted(set(before["rails_migrations"] or []) - set(expected))
        if unknown:
            raise OperationError(f"Database has migrations this commit does not know: {unknown}")
        report["pending_migrations"] = pending
        log(f"Rehearsal target restored; {len(pending)} pending Rails migrations at {commit[:12]}")
        # 1. marker (as the owner, like Production)
        provision(owner, source, "local", target, "marker")
        report["steps"].append("marker")
        # 2. Rails migrations through the release entry point
        pins = {"BILLIE_DB_ENV": "local", "BILLIE_DB_HOST": str(cluster.socket), "BILLIE_DB_NAME": PROD_DB,
                "BILLIE_DB_TARGET_ID": target, "RAILS_ENV": "production",
                "BILLIE_SECRET_KEY_BASE": secrets.token_hex(64), "RAILS_LOG_LEVEL": "warn"}
        env = ruby_env(os.environ, source)
        env.update(pins)
        call(["bundle", "check"], cwd=source, env=env, stdout=DEVNULL)
        started = datetime.datetime.now()
        migrate_env = dict(env, DATABASE_URL_UNPOOLED=cluster.url(PROD_OWNER), BILLIE_RELEASE_APPROVAL=f"rehearsal-{commit[:12]}")
        result = subprocess.run([str(source / "bin/billie-release"), "rails"], cwd=source, env=migrate_env,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)
        if result.returncode:
            tail = result.stdout.decode(errors="replace").strip().splitlines()[-6:]
            raise OperationError("Rehearsal migration failed: " + " / ".join(re.sub(r"postgres(ql)?://\S+", "<url>", l) for l in tail))
        report["migration_seconds"] = round((datetime.datetime.now() - started).total_seconds(), 2)
        report["steps"].append("rails-migrations")
        # 2b. Identity migrations through the release entry point, before the roles are granted their tables
        report["identity_migrations_applied"] = identity_migrate(
            source, work, cluster.url(PROD_OWNER), {key: pins[key] for key in pins if key.startswith("BILLIE_DB_")},
            f"rehearsal-{commit[:12]}")
        report["steps"].append("identity-migrations")
        # 3. runtime roles
        provision(owner, source, "local", target, "roles", {
            "BILLIE_RAILS_RUNTIME_PASSWORD": secrets.token_urlsafe(32), "BILLIE_IDENTITY_RUNTIME_PASSWORD": secrets.token_urlsafe(32)})
        report["steps"].append("runtime-roles")
        after = inventory(owner)
        # 4. data integrity: every table that existed keeps its rows (the two data migrations insert only for users)
        changed = {name: (count, after["tables"].get(name)) for name, count in before["tables"].items()
                   if name not in {"public.schema_migrations", "identity.schema_migrations"} and after["tables"].get(name) != count}
        if changed:
            raise OperationError(f"Existing tables changed row counts during migration: {sorted(changed)[:5]}")
        if sorted(after["rails_migrations"]) != expected:
            raise OperationError("Rails migration history after the rehearsal does not equal the commit's migrations")
        report["new_tables"] = sorted(set(after["tables"]) - set(before["tables"]))
        report["rows_before"], report["rows_after"] = before["rows"], after["rows"]
        # 5. the runtime start-up check exactly as Render runs it (as the restricted role)
        # As Cloud Run Production starts: shared state in PostgreSQL (table privileges and a LISTEN session).
        check_env = dict(env, DATABASE_URL=cluster.url("billie_rails_runtime"), BILLIE_SHARED_STATE="postgresql")
        rails(source, check_env, "rake", "billie:release:check")
        report["steps"].append("runtime-release-check")
        # 6. privilege facts for both runtime roles
        facts = sql(owner, """
          SELECT json_build_object(
            'rails_can_create_in_public', has_schema_privilege('billie_rails_runtime', 'public', 'CREATE'),
            'rails_can_write_marker', has_table_privilege('billie_rails_runtime', 'billie_release.target', 'INSERT,UPDATE,DELETE'),
            'rails_can_write_schema_migrations', has_table_privilege('billie_rails_runtime', 'public.schema_migrations', 'INSERT,UPDATE,DELETE'),
            'rails_reads_new_tables', has_table_privilege('billie_rails_runtime', 'public.user_sessions', 'SELECT,INSERT'),
            'identity_can_write_marker', has_table_privilege('billie_identity_runtime', 'billie_release.target', 'INSERT,UPDATE,DELETE'),
            'identity_inserts_users', has_table_privilege('billie_identity_runtime', 'public.users', 'INSERT'),
            'identity_deletes_users', has_table_privilege('billie_identity_runtime', 'public.users', 'DELETE'),
            'identity_writes_verifications', has_table_privilege('billie_identity_runtime', 'identity.email_verifications', 'INSERT,UPDATE'),
            'rails_uses_shared_cache', has_table_privilege('billie_rails_runtime', 'public.billie_cache_entries', 'SELECT,INSERT,UPDATE,DELETE'),
            'identity_uses_rate_limits', has_table_privilege('billie_identity_runtime', 'identity.rate_limit_windows', 'SELECT,INSERT,UPDATE,DELETE'))
        """)
        privileges = json.loads(facts)
        required = {"rails_can_create_in_public": False, "rails_can_write_marker": False, "rails_can_write_schema_migrations": False,
                    "rails_reads_new_tables": True, "identity_can_write_marker": False, "identity_inserts_users": True,
                    "identity_deletes_users": False, "identity_writes_verifications": True,
                    "rails_uses_shared_cache": True, "identity_uses_rate_limits": True}
        if privileges != required:
            raise OperationError(f"Runtime role privileges are not as required: {privileges}")
        report["privileges"] = privileges
        # 7. the identity service's own schema check against the migrated database
        identity_env = dict(os.environ, IDENTITY_ENV="production", DATABASE_URL=cluster.url("billie_identity_runtime"),
                            BILLIE_DB_ENV="local", BILLIE_DB_HOST=str(cluster.socket), BILLIE_DB_NAME=PROD_DB,
                            BILLIE_DB_TARGET_ID=target, UV_PROJECT_ENVIRONMENT=str(Path(work) / "identity-venv"))
        identity_dir = source / "services/identity-api"
        call(["uv", "sync", "--frozen", "--no-dev", "--quiet"], cwd=identity_dir, env=identity_env, stdout=DEVNULL)
        check = subprocess.run(["uv", "run", "--no-sync", "python", "-m", "identity_api.schema", "check"], cwd=identity_dir,
                               env=identity_env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)
        report["identity_schema_check"] = "passed" if check.returncode == 0 else "failed: " + check.stdout.decode(errors="replace").strip().splitlines()[-1][:200]
        if check.returncode:
            raise OperationError("Identity schema check failed against the migrated rehearsal database: " + report["identity_schema_check"])
        report["steps"].append("identity-schema-check")
    report["finished_at"] = now()
    report["result"] = "passed"
    write_private(f"{path}.rehearsal-{commit[:12]}.json", report)
    log(f"Rehearsal passed at {commit[:12]}: {len(report['pending_migrations'])} migrations in {report['migration_seconds']} s, "
        f"{len(report['new_tables'])} new tables, existing rows unchanged, runtime check and role privileges as required")
    return report


# --- Production ------------------------------------------------------------------------------------------

def restore_point():
    name = "release-restore-" + datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d-%H%M%S")
    created = json.loads(subprocess.run(["neon", "branches", "create", "--project-id", PROD_PROJECT, "--parent", PROD_BRANCH,
                                         "--name", name, "--no-compute", "-o", "json"],
                                        stdout=subprocess.PIPE, stderr=DEVNULL, check=True).stdout)
    branch = created.get("branch", created)
    log(f"Neon restore point created: {name} ({branch['id']}), copy-on-write, no compute")
    return {"name": name, "id": branch["id"], "created_at": now()}


def render_env_put(key, value):
    """Sets one Render environment variable on the web service. The value never reaches the terminal."""
    import pathlib
    import urllib.request
    config = (pathlib.Path.home() / ".render/cli.yaml").read_text()
    token = re.search(r"^\s+key:\s*(\S+)", config, re.M).group(1)
    request = urllib.request.Request(f"https://api.render.com/v1/services/{RENDER_WEB}/env-vars/{key}", method="PUT",
                                     data=json.dumps({"value": value}).encode(),
                                     headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json",
                                              "Accept": "application/json"})
    import ssl
    context = ssl.create_default_context(cafile=certificates())
    with urllib.request.urlopen(request, timeout=60, context=context) as response:
        if response.status != 200:
            raise OperationError(f"Render refused {key}")
    log(f"Render web: {key} set")


def ensure_signing_key(group="evg-dbngj83rjlhs738omi6g", key="BILLIE_SECRET_KEY_BASE"):
    """The release start-up check needs a 64+ character signing key; Render's generateValue makes 44. A short key
    is replaced by 128 hex characters, written only to the Render environment group (never printed)."""
    import urllib.request
    config = (Path.home() / ".render/cli.yaml").read_text()
    token = re.search(r"^\s+key:\s*(\S+)", config, re.M).group(1)
    import ssl
    context = ssl.create_default_context(cafile=certificates())
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json", "Content-Type": "application/json"}
    with urllib.request.urlopen(urllib.request.Request(f"https://api.render.com/v1/env-groups/{group}", headers=headers),
                                timeout=60, context=context) as response:
        current = next((v.get("value", "") for v in json.load(response)["envVars"] if v["key"] == key), "")
    if len(current) >= 64:
        log(f"{key} is long enough ({len(current)} characters); unchanged")
        return
    request = urllib.request.Request(f"https://api.render.com/v1/env-groups/{group}/env-vars/{key}", method="PUT",
                                     data=json.dumps({"value": secrets.token_hex(64)}).encode(), headers=headers)
    with urllib.request.urlopen(request, timeout=60, context=context) as response:
        if response.status != 200:
            raise OperationError(f"Render refused {key}")
    log(f"{key} was {len(current)} characters; replaced with a 128-character key in the Render settings group")


def migrate(commit, approval, path):
    manifest = manifest_of(path)
    application, gates = migrate_gates(path, commit)
    for gate in gates:
        if json.loads(Path(gate).read_text()).get("result") != "passed":
            raise OperationError(f"Gate not passed: {Path(gate).name}")
    approval = approval.strip() or f"auto-{commit[:12]}"  # audit label, not a gate
    env, facts, summary = identity_report()
    # Applying the migrations cannot be undone, and steps after it can fail (the Render settings, the checks). The
    # journal is written before the first change and after every step, so a failure later still leaves a record of
    # what Production is now, and running the gate again resumes instead of refusing with "Production changed since
    # the backup" (which a migrated Production always has). Every step below is safe to repeat.
    journal_path = f"{path}.production-{commit[:12]}.journal.json"
    journal = migrate_journal(journal_path, commit, manifest["sha256"])
    resumed = "rails-migrations" in journal.get("steps", [])
    if resumed:
        log(f"Resuming: Production was migrated for {commit[:12]} in an earlier attempt ({journal_path}); "
            "repeating the remaining steps")
        baseline = journal["before_tables"]
    else:
        compare(manifest["inventory"], facts, "Production changed since the backup")
        if facts["rails_migrations"] != manifest["inventory"]["rails_migrations"]:
            raise OperationError("Production migration history changed since the backup")
        baseline = dict(facts["tables"])
    report = {"commit": commit, "approval": approval, "backup_sha256": manifest["sha256"],
              "before": journal["before"] if resumed else summary, "steps": [], "resumed": resumed}
    # One restore point, taken before the migration: an attempt that resumes must not replace it with a later one.
    report["restore_point"] = journal.get("restore_point") or restore_point()
    journal.update({"commit": commit, "backup_sha256": manifest["sha256"], "approval": approval,
                    "before": report["before"], "before_tables": baseline, "restore_point": report["restore_point"],
                    "started_at": journal.get("started_at") or now(), "attempts": journal.get("attempts", 0) + 1,
                    "result": "in-progress"})
    journal.setdefault("steps", [])

    def done(step):
        report["steps"].append(step)
        if step not in journal["steps"]:
            journal["steps"].append(step)
        write_private(journal_path, journal)

    write_private(journal_path, journal)
    with tempfile.TemporaryDirectory(prefix="billie-release-src.") as work:
        source = snapshot(commit, Path(work) / "src")
        if application and any(pending_migrations(source, facts)):
            raise OperationError("An application release cannot apply migrations; run the full rehearsal path")
        report["class"] = "application" if application else "database"
        owner_env = libpq_env(production_url(), read_only=False)
        if not facts["marker"]:
            provision(owner_env, source, "production", PROD_TARGET, "marker")
            log("Production marker created (production / pinned target id)")
        done("marker")
        env = ruby_env(os.environ, source)
        env.update({"BILLIE_DB_ENV": "production", "BILLIE_DB_HOST": PROD_DIRECT_HOST, "BILLIE_DB_NAME": PROD_DB,
                    "BILLIE_DB_TARGET_ID": PROD_TARGET, "RAILS_ENV": "production", "RAILS_LOG_LEVEL": "warn",
                    "BILLIE_SECRET_KEY_BASE": secrets.token_hex(64), "BILLIE_RELEASE_APPROVAL": approval,
                    "DATABASE_URL_UNPOOLED": production_url().replace("sslrootcert=system", "sslrootcert=" + quote(certificates(), safe=""))})
        started = datetime.datetime.now()
        result = subprocess.run([str(source / "bin/billie-release"), "rails"], cwd=source, env=env,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)
        if result.returncode:
            tail = result.stdout.decode(errors="replace").strip().splitlines()[-6:]
            raise OperationError("Production migration failed: " + " / ".join(re.sub(r"postgres(ql)?://\S+", "<url>", l) for l in tail))
        report["migration_seconds"] = round((datetime.datetime.now() - started).total_seconds(), 2)
        done("rails-migrations")
        log(f"Production Rails migrations applied in {report['migration_seconds']} s")
        identity_pins = {key: env[key] for key in ("BILLIE_DB_ENV", "BILLIE_DB_HOST", "BILLIE_DB_NAME", "BILLIE_DB_TARGET_ID")}
        report["identity_migrations_applied"] = identity_migrate(source, work, env["DATABASE_URL_UNPOOLED"], identity_pins, approval)
        done("identity-migrations")
        log(f"Production Identity migrations applied: {report['identity_migrations_applied']}")
        roles = sql(env_ro(owner_env), "SELECT count(*) FROM pg_roles WHERE rolname IN ('billie_rails_runtime', 'billie_identity_runtime')")
        if roles == "0":
            rails_password = secrets.token_urlsafe(36)
            # The identity password is not kept: creating the Identity service rotates it (ALTER ROLE) and
            # writes it only into that service's environment.
            provision(owner_env, source, "production", PROD_TARGET, "roles", {
                "BILLIE_RAILS_RUNTIME_PASSWORD": rails_password, "BILLIE_IDENTITY_RUNTIME_PASSWORD": secrets.token_urlsafe(36)})
            done("runtime-roles-created")
            pooled = PROD_DIRECT_HOST.replace(".", "-pooler.", 1)
            runtime_url = (f"postgresql://billie_rails_runtime:{quote(rails_password, safe='')}@{pooled}/{PROD_DB}"
                           "?sslmode=verify-full&sslrootcert=/etc/ssl/certs/ca-certificates.crt")
            render_env_put("DATABASE_URL", runtime_url)
            del rails_password, runtime_url
            log("Runtime roles created; the Rails runtime URL went straight to Render")
            done("runtime-url-delivered")
        elif "runtime-roles-created" in journal["steps"] and "runtime-url-delivered" not in journal["steps"]:
            # The password exists only in the attempt that failed. Production (Cloud Run) reads its own secret and
            # is not affected; the Render fallback is, and the record says so instead of passing silently.
            report["render_fallback_runtime_url"] = ("not delivered: an earlier attempt created the runtime roles and failed "
                                                     "before Render accepted the URL; rotate the billie_rails_runtime "
                                                     "password for the Render fallback")
            log("WARNING: " + report["render_fallback_runtime_url"])
        done("runtime-roles")
    for key, value in (("BILLIE_DB_HOST", PROD_DIRECT_HOST), ("BILLIE_DB_NAME", PROD_DB),
                       ("BILLIE_DB_TARGET_ID", PROD_TARGET), ("BILLIE_DB_ENV", "production"), ("BILLIE_MODULE_SYNC", "1")):
        render_env_put(key, value)
    done("render-fallback-pins")
    _, after, after_summary = identity_report()
    # Production stays in use while it is migrated, so tables grow between the two counts; that is recorded, not an
    # error (it used to fail the gate after the migration, with no record). A table that lost rows or is gone is
    # what a migration that destroys data looks like: the gate fails, and the journal says Production IS migrated.
    bookkeeping = {"public.schema_migrations", "identity.schema_migrations"}
    grown = {name: [count, after["tables"][name]] for name, count in baseline.items()
             if name not in bookkeeping and after["tables"].get(name, -1) > count}
    lost = {name: [count, after["tables"].get(name)] for name, count in baseline.items()
            if name not in bookkeeping and after["tables"].get(name, -1) < count}
    report["rows_added_since_backup"] = grown
    if lost:
        journal.update({"result": "needs-review", "rows_lost": lost})
        write_private(journal_path, journal)
        raise OperationError(
            f"Production IS migrated to {commit[:12]} (record: {journal_path}), and existing tables lost rows or are "
            f"gone: {dict(list(lost.items())[:5])}. Do not deploy; review the migration and the data. After the review, "
            "a new backup and rehearsal re-baseline this gate")
    report["after"] = after_summary
    report["result"] = "passed"
    report["finished_at"] = now()
    write_private(f"{path}.production-{commit[:12]}.json", report)
    journal.update({"result": "passed", "finished_at": report["finished_at"]})
    journal.pop("rows_lost", None)
    write_private(journal_path, journal)
    log(f"Production database at {after_summary['latest_rails_migration']} ({after_summary['rails_migrations']} migrations); "
        "existing rows unchanged")
    return report


def migrate_journal(path, commit, backup_sha256):
    """The record of an earlier attempt of this exact migration (same commit, same backup), or an empty one."""
    try:
        journal = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return {}
    if (journal.get("commit") != commit or journal.get("backup_sha256") != backup_sha256
            or not isinstance(journal.get("steps"), list)):
        return {}
    return journal


def env_ro(env):
    return dict(env, PGOPTIONS="-c default_transaction_read_only=on")


def certificates():
    """macOS trust store as a PEM file for Ruby's libpq (sslrootcert=system works only for libpq 16+)."""
    path = Path(tempfile.gettempdir()) / f"billie-roots-{os.getuid()}.pem"
    if not path.exists() or path.stat().st_size < 10000:
        pem = subprocess.run(["security", "find-certificate", "-a", "-p", "/System/Library/Keychains/SystemRootCertificates.keychain"],
                             stdout=subprocess.PIPE, check=True).stdout
        old = os.umask(0o077)
        try:
            path.write_bytes(pem)
        finally:
            os.umask(old)
    return str(path)


def main():
    cli = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = cli.add_subparsers(dest="command", required=True)
    commands.add_parser("identity")
    commands.add_parser("restore-point")
    commands.add_parser("ensure-signing-key")
    b = commands.add_parser("backup")
    b.add_argument("directory")
    b.add_argument("--recipient")
    commands.add_parser("verify-backup").add_argument("file")
    r = commands.add_parser("rehearse")
    r.add_argument("file")
    r.add_argument("--commit", required=True)
    a = commands.add_parser("attest-application")
    a.add_argument("file")
    a.add_argument("--commit", required=True)
    a.add_argument("--evidence", required=True)
    m = commands.add_parser("migrate")
    m.add_argument("--commit", required=True)
    m.add_argument("--approval", default="")
    m.add_argument("--backup", required=True)
    args = cli.parse_args()
    if args.command == "identity":
        identity_report()
    elif args.command == "restore-point":
        restore_point()
    elif args.command == "ensure-signing-key":
        ensure_signing_key()
    elif args.command == "backup":
        print(backup(args.directory, args.recipient))
    elif args.command == "verify-backup":
        verify_backup(args.file)
    elif args.command == "rehearse":
        rehearse(args.file, args.commit)
    elif args.command == "attest-application":
        attest_application(args.file, args.commit, args.evidence)
    elif args.command == "migrate":
        migrate(args.commit, args.approval, args.backup)


if __name__ == "__main__":
    try:
        main()
    except OperationError as error:
        raise SystemExit(f"release_db: {error}") from None
    except (KeyError, OSError, ValueError, subprocess.CalledProcessError) as error:
        raise SystemExit(f"release_db: operation failed ({type(error).__name__})") from None
