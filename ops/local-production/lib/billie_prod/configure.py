"""configure: write $BASE/secrets/*.env and file mounts from Google Secret Manager, without printing values.

Names come from migration/secrets.json (mirrors ops/cloud-run/service.py and baie_layers.py). Values are read with
`gcloud secrets versions access` into memory only and written with 0640 (group _billieprod when that group exists).
--dry-run lists secret NAMES and target files; it never calls gcloud.
"""
from __future__ import annotations

import json
import os
import shlex
import subprocess
import sys
from pathlib import Path

from . import common as c


def load_map() -> dict:
    return json.loads((c.LOCAL_PROD_DIR / "migration" / "secrets.json").read_text())


def secrets_dir() -> Path:
    return c.base() / "secrets"


def _group_gid():
    try:
        import grp
        return grp.getgrnam(c.SERVICE_USER).gr_gid
    except (ImportError, KeyError):
        return None


def write_secret_file(path: Path, data: bytes) -> None:
    """Atomic write, 0640, group _billieprod when present. Never logs the content."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp%d" % os.getpid())
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        gid = _group_gid()
        if gid is not None:
            try:
                os.chown(str(tmp), -1, gid)
            except OSError:
                pass            # owner not in the group: privileged-setup adds them; the service then cannot read until it does
        os.chmod(str(tmp), 0o640)
        os.replace(str(tmp), str(path))
    finally:
        if tmp.exists():
            tmp.unlink()


def shell_quote(v: str) -> str:
    return "'" + v.replace("'", "'\\''") + "'"


def fetch(project: str, name: str):
    """Returns (value-or-None, error-text). The value stays in memory."""
    gcloud = os.environ.get("BILLIE_GCLOUD", "gcloud")
    try:
        r = subprocess.run([gcloud, "secrets", "versions", "access", "latest", "--secret=" + name, "--project=" + project],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
    except FileNotFoundError:
        return None, "gcloud not found (brew install --cask gcloud-cli, then gcloud auth login)"
    except subprocess.TimeoutExpired:
        return None, "timeout"
    if r.returncode != 0:
        err = r.stderr.decode("utf-8", "replace").strip().splitlines()
        return None, (err[-1][:160] if err else "exit %d" % r.returncode)
    return r.stdout, ""


def plan(m: dict) -> list:
    items = []
    for e in m["env"]:
        items.append({"kind": "env", "file": e["file"], "var": e["var"], "secret": m["prefix"] + e["secret"], "required": e["required"]})
    for f in m["files"]:
        items.append({"kind": "file", "file": f["path"], "var": f["env"], "secret": m["prefix"] + f["secret"], "required": f["required"]})
    return items


def local_db_env() -> str:
    port = os.environ.get("BILLIE_PROD_PG_PORT", "5433")
    db = os.environ.get("BILLIE_PROD_DB_NAME", "billie_production")
    lines = ["# Local database targets: no password here, libpq reads it from a password file.",
             "RAILS_DATABASE_URL=postgresql://billie_rails_runtime@127.0.0.1:%s/%s" % (port, db),
             "IDENTITY_DATABASE_URL=postgresql://billie_identity_runtime@127.0.0.1:%s/%s" % (port, db)]
    if not hasattr(c, "db_credentials_dir"):      # legacy layout: one shared pgpass; the per-service layout selects its own
        lines.append("PGPASSFILE=%s" % (c.base() / "state" / "pgpass"))
    return "\n".join(lines) + "\n"


def run(ctx, args) -> int:
    m = load_map()
    project = getattr(args, "project", None) or m["project"]
    items = plan(m)
    sd = secrets_dir()
    ctx.say("configure: %d secrets from project %s into %s (%s)" % (len(items), project, sd, "dry-run: names only" if ctx.dry_run else "values stay in memory"))
    if ctx.dry_run:
        for it in items:
            ctx.say("  %-8s %-45s -> %s %s%s" % (it["kind"], it["secret"], it["file"], it["var"], "" if it["required"] else " (optional)"))
        ctx.say("  env      %-45s -> %s" % ("(local database URLs, no password)", "local-database.env"))
        ctx.emit({"dry_run": True, "secrets": [{k: it[k] for k in ("secret", "file", "var", "required")} for it in items]})
        return 0
    values, status = {}, {}
    for it in items:
        v, err = fetch(project, it["secret"])
        if v is None:
            status[it["secret"]] = "missing-required" if it["required"] else "missing-optional"
            ctx.say("  %-45s %s (%s)" % (it["secret"], status[it["secret"]], err))
        else:
            values[it["secret"]] = v
            status[it["secret"]] = "read"
    required_missing = [k for k, s in status.items() if s == "missing-required"]
    if required_missing and not getattr(args, "allow_partial", False):
        ctx.say("configure: %d required secret(s) unreadable; nothing written (use --allow-partial to write the rest). "
                "Check: gcloud auth login; gcloud config set project %s" % (len(required_missing), project))
        ctx.emit({"ok": False, "status": status})
        return 1
    files = {}
    envlines = {}
    for it in items:
        v = values.get(it["secret"])
        if v is None:
            continue
        if it["kind"] == "env":
            try:
                text = v.decode("utf-8")
            except UnicodeDecodeError:
                ctx.say("  %s is not UTF-8 text; skipped" % it["secret"])
                continue
            envlines.setdefault(it["file"], []).append("%s=%s" % (it["var"], shell_quote(text)))
        else:
            files[it["file"]] = v
            envlines.setdefault("files.env", []).append("%s=%s" % (it["var"], shell_quote(str(sd / it["file"]))))
    sd.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(str(sd), 0o750)
    except OSError:
        pass
    written = []
    for fname, lines in sorted(envlines.items()):
        body = "# Written by billie-production configure from Secret Manager. Not for Git.\n" + "\n".join(lines) + "\n"
        write_secret_file(sd / fname, body.encode("utf-8"))
        written.append(fname)
    for rel, data in sorted(files.items()):
        write_secret_file(sd / rel, data)
        written.append(rel)
    write_secret_file(sd / "local-database.env", local_db_env().encode())
    written.append("local-database.env")
    values.clear()
    rec = {"configured_at": c.now_iso(), "project": project, "files": sorted(written), "status": status}
    st = c.control_dir()  # owner-only; state/ belongs to the cluster account in the installed layout
    st.mkdir(mode=0o700, parents=True, exist_ok=True)
    (st / "configure.json").write_text(json.dumps(rec, indent=2, sort_keys=True) + "\n")
    ctx.say("configure: wrote %d files (0640): %s" % (len(written), ", ".join(sorted(written))))
    missing_opt = sorted(k for k, s in status.items() if s == "missing-optional")
    if missing_opt:
        ctx.say("  optional secrets absent: " + ", ".join(missing_opt))
    ctx.log("configure", files=sorted(written))
    ctx.emit({"ok": True, "files": sorted(written), "status": status})
    return 0
