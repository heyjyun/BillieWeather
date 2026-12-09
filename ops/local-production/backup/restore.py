"""Restore an encrypted Production backup. Never restores over the live database.

  restore.sh FILE --rehearse            restore into a disposable scratch cluster and compare with the manifest
  restore.sh FILE --into-db NAME        restore into a NEW database NAME on the Production cluster (must not exist,
                                        must differ from the live database); compared with the manifest afterwards
  options: --dry-run
Decryption uses the GPG secret key in the running user's keyring (passphrase via gpg-agent/pinentry).
Promoting a restored database to live is a separate, owner-authorized cutover step.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bkcommon as b  # noqa: E402


def stream(file: Path, restore_cmd, env=None):
    g = subprocess.Popen(["gpg", "--batch", "--decrypt", str(file)], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    r = subprocess.Popen(restore_cmd, stdin=g.stdout, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, env=env)
    g.stdout.close()
    rerr = r.stderr.read().decode("utf-8", "replace")
    r.wait()
    gerr = g.stderr.read().decode("utf-8", "replace")
    g.wait()
    if g.returncode != 0:
        raise SystemExit("decryption failed: " + gerr.strip()[-300:])
    if r.returncode != 0:
        raise SystemExit("pg_restore failed: " + rerr.strip()[-300:])


def main(argv):
    if not argv or argv[0].startswith("--"):
        print(__doc__); return 2
    file = Path(argv[0])
    dry = "--dry-run" in argv
    rehearse = "--rehearse" in argv
    into = argv[argv.index("--into-db") + 1] if "--into-db" in argv else ""
    if not (rehearse or into):
        print(__doc__); return 2
    m = re.match(r"production-(\d{8}T\d{6}Z)\.dump\.gpg$", file.name)
    if not file.exists() or not m:
        raise SystemExit("not a backup file: %s" % file)
    manifest_path = file.with_name("production-%s.manifest.json" % m.group(1))
    manifest = json.loads(manifest_path.read_text())
    digest = b.sha256_file(file)
    if digest != manifest["sha256"]:
        raise SystemExit("sha256 mismatch: backup file does not match its manifest")
    b.log("sha256 ok (%s)" % digest[:16])
    if into and (into == b.DB or not re.fullmatch(r"[a-z][a-z0-9_]{0,62}", into)):
        raise SystemExit("refusing target database %r (must be a new name, not the live database)" % into)
    if dry:
        b.log("dry-run: would restore %s into %s" % (file.name, "a scratch cluster" if rehearse else into))
        return 0
    if rehearse:
        sc = b.ScratchCluster(Path(os.environ.get("BILLIE_BACKUP_SCRATCH", str(b.BASE / "backups" / "scratch"))))
        try:
            sc.start()
            stream(file, sc.restore_cmd())
            s = sc.session()
            try:
                fp = b.fingerprint(s)
            finally:
                s.close()
        finally:
            sc.cleanup()
        where = "scratch cluster (removed)"
    else:
        env = dict(os.environ, PGHOST=b.SOCK, PGPORT=b.PORT, PGOPTIONS="-c client_min_messages=warning")
        if b.SUPER:
            env["PGUSER"] = b.SUPER
        adm = b.Psql(b.SOCK, b.PORT, "postgres", b.SUPER)
        try:
            if adm.q("SELECT 1 FROM pg_database WHERE datname='%s'" % into):
                raise SystemExit("database %s already exists; choose a new name" % into)
            adm.q("CREATE DATABASE %s OWNER billie_migrator TEMPLATE template0 ENCODING 'UTF8'" % into)
        finally:
            adm.close()
        stream(file, [b.tool("pg_restore"), "--exit-on-error", "--no-password", "-d", into], env=env)
        s = b.Psql(b.SOCK, b.PORT, into, b.SUPER)
        try:
            fp = b.fingerprint(s)
        finally:
            s.close()
        where = "database " + into
    src = {"tables": manifest["tables"], "constraints": manifest["constraints"], "indexes": manifest["indexes"], "sequences": manifest["sequences"]}
    problems = b.compare(src, fp)
    if problems:
        b.log("restored into %s but verification FAILED: %s" % (where, "; ".join(problems[:5])))
        return 1
    b.log("restored into %s; %d tables, %d rows match the manifest" % (where, len(fp["tables"]), sum(t["rows"] for t in fp["tables"].values())))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
