"""Daily Production backup: one pg_dump stream, tee'd into gpg (stored) and pg_restore (verification).

  backup.sh [run]            take, encrypt, verify, record, prune
  backup.sh prune            apply retention only
  backup.sh status           print the last status (exit 1 if the last success is older than 26 h or the last run failed)
  options: --dry-run
Settings (environment, all optional except a recipient): BILLIE_BACKUP_GPG_RECIPIENT (or ~/.billieweather-backup/config),
BILLIE_BACKUP_RETENTION_DAYS (30), BILLIE_BACKUP_MIN_FREE_MB (2048), BILLIE_BACKUP_DIR, BILLIE_BACKUP_SCRATCH, GNUPGHOME.
The database is read through the unix socket as the cluster owner (peer authentication): run as that user.
"""
from __future__ import annotations

import fcntl
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bkcommon as b  # noqa: E402

RETENTION = int(os.environ.get("BILLIE_BACKUP_RETENTION_DAYS", "30"))
MIN_FREE_MB = int(os.environ.get("BILLIE_BACKUP_MIN_FREE_MB", "2048"))
SCRATCH_PARENT = Path(os.environ.get("BILLIE_BACKUP_SCRATCH", str(b.BASE / "backups" / "scratch")))
STATUS = b.STATE / "backup-status.json"


class Failure(Exception):
    def __init__(self, kind, msg):
        super().__init__(msg)
        self.kind = kind


def write_status(**kw):
    old = {}
    try:
        old = json.loads(STATUS.read_text())
    except (OSError, ValueError):
        pass
    old.update(kw)
    b.atomic_json(STATUS, old)


def lock():
    """One backup at a time: an exclusive flock on backups/backup.lock. The kernel drops it when the holder dies, so a
    crash never leaves a stale lock and a reused pid can never block a backup. Returns the open file (keep it open)."""
    p = b.BACKUPS.parent / "backup.lock"
    p.parent.mkdir(parents=True, exist_ok=True)
    if p.is_dir() and not p.is_symlink():          # legacy mkdir-style lock from an earlier version
        shutil.rmtree(str(p), ignore_errors=True)
    fd = os.open(str(p), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        holder = os.pread(fd, 32, 0).decode("ascii", "replace").strip()
        os.close(fd)
        raise Failure("backup-busy", "another backup is running (pid %s)" % (holder or "?"))
    os.ftruncate(fd, 0)
    os.pwrite(fd, str(os.getpid()).encode(), 0)
    return fd


def unlock(fd):
    try:
        fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


PIPE_WAIT_S = int(os.environ.get("BILLIE_BACKUP_PIPE_WAIT_S", "1800"))


def tee_pipeline(source, sinks, chunk=1 << 20):
    """Stream source.stdout into every sink's stdin. If any sink dies, stop: the source is killed (otherwise it blocks
    forever on a full pipe once nobody reads, and waiting on it deadlocks), the other sinks get EOF. Returns
    (bytes_streamed, {name: returncode}); stderr of every process is drained by threads (dict errs)."""
    errs = {}

    def drain(name, p):
        if p.stderr:
            errs[name] = p.stderr.read().decode("utf-8", "replace")
            p.stderr.close()
    procs = [("source", source)] + list(sinks)
    ths = [threading.Thread(target=drain, args=(n, p), daemon=True) for n, p in procs]
    for t in ths:
        t.start()
    total, broken = 0, False
    try:
        while True:
            data = source.stdout.read(chunk)
            if not data:
                break
            total += len(data)
            for name, p in sinks:
                try:
                    p.stdin.write(data)
                except (BrokenPipeError, OSError):
                    broken = True
            if broken:
                break
    finally:
        for _, p in sinks:
            try:
                p.stdin.close()
            except OSError:
                pass
        try:
            source.stdout.close()
        except OSError:
            pass
        if broken and source.poll() is None:
            source.kill()
    rcs = {}
    for name, p in procs:
        try:
            rcs[name] = p.wait(timeout=PIPE_WAIT_S)
        except subprocess.TimeoutExpired:
            p.kill()
            rcs[name] = p.wait()
    for t in ths:
        t.join(timeout=10)
    if broken and rcs.get("source") == 0:
        rcs["source"] = -9
    return total, rcs, errs


def disk_check(dbsize: int):
    need = max(MIN_FREE_MB * 2**20, 3 * dbsize)
    for p in (b.BACKUPS, SCRATCH_PARENT):
        p.mkdir(parents=True, exist_ok=True)
        free = shutil.disk_usage(str(p)).free
        if free < need:
            raise Failure("low-disk", "not enough free disk at %s: %d MB free, %d MB needed" % (p, free // 2**20, need // 2**20))
    return need


def prune(dry=False):
    """Delete backup sets older than RETENTION days. The newest verified set is never deleted."""
    sets = {}
    for m in b.BACKUPS.glob("production-*.manifest.json"):
        ts = m.name[len("production-"):-len(".manifest.json")]
        try:
            when = b.parse_stamp(ts)
            verified = bool(json.loads(m.read_text()).get("verified", {}).get("ok"))
        except (ValueError, OSError):
            continue
        sets[ts] = (when, verified)
    newest = max((t for t, (_, v) in sets.items() if v), default=None)
    cutoff = b.now_utc().timestamp() - RETENTION * 86400
    removed = []
    for ts, (when, ok) in sorted(sets.items()):
        if when.timestamp() < cutoff and ts != newest:
            removed.append(ts)
            if not dry:
                for suffix in (".dump.gpg", ".globals.sql.gpg", ".manifest.json", ".sha256"):
                    try:
                        (b.BACKUPS / ("production-%s%s" % (ts, suffix))).unlink()
                    except OSError:
                        pass
    for p in b.BACKUPS.glob("*.partial"):
        if p.stat().st_mtime < time.time() - 86400 and not dry:
            p.unlink()
    b.log("retention: %s %d set(s) older than %d days; newest verified kept: %s" % ("would remove" if dry else "removed", len(removed), RETENTION, newest))
    return removed, newest


def pg_env():
    env = dict(os.environ, PGHOST=b.SOCK, PGPORT=b.PORT, PGOPTIONS="-c client_min_messages=warning")
    if b.SUPER:
        env["PGUSER"] = b.SUPER
    return env


def run_backup(dry):
    rec = b.recipient()
    if not rec:
        raise Failure("backup-failed", "no GPG recipient (BILLIE_BACKUP_GPG_RECIPIENT or ~/.billieweather-backup/config); refusing an unencrypted backup")
    fpr = b.gpg_fingerprint(rec)
    if not fpr:
        raise Failure("backup-failed", "GPG public key for the recipient is not in the keyring")
    src = b.Psql(b.SOCK, b.PORT, b.DB, b.SUPER)
    try:
        dbsize = int(src.q("SELECT pg_database_size(current_database())")[0])
        version = src.q("SHOW server_version")[0]
        need = disk_check(dbsize)
        if dry:
            b.log("dry-run: db %d MB, need %d MB free, recipient %s, would dump -> gpg + scratch restore, then prune" % (dbsize // 2**20, need // 2**20, fpr[-16:]))
            prune(dry=True)
            return None
        ts = b.stamp()
        t0 = time.time()
        final = b.BACKUPS / ("production-%s.dump.gpg" % ts)
        part = b.BACKUPS / ("production-%s.dump.gpg.partial" % ts)
        scratch = b.ScratchCluster(SCRATCH_PARENT)
        procs = []
        try:
            b.log("starting scratch cluster")
            scratch.start()
            src.q("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
            snap = src.q("SELECT pg_export_snapshot()")[0]
            source_fp = b.fingerprint(src)
            b.log("source fingerprint: %d tables, %d rows" % (len(source_fp["tables"]), sum(t["rows"] for t in source_fp["tables"].values())))
            env = pg_env()
            dump = subprocess.Popen([b.tool("pg_dump"), "-Fc", "--no-password", "--snapshot=" + snap, "-d", b.DB],
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
            gpg = subprocess.Popen(["gpg", "--batch", "--yes", "--trust-model", "always", "--encrypt", "--recipient", fpr,
                                    "--compress-algo", "none", "--output", str(part)], stdin=subprocess.PIPE,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            rest = subprocess.Popen(scratch.restore_cmd(), stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            procs = [dump, gpg, rest]
            total, rcs, errs = tee_pipeline(dump, [("gpg", gpg), ("pg_restore", rest)])
            rcs["pg_dump"] = rcs.pop("source")
            errs["pg_dump"] = errs.pop("source", "")
            bad = [n for n, rc in rcs.items() if rc != 0]
            if bad:
                detail = "; ".join("%s rc=%d %s" % (n, rcs[n], errs.get(n, "").strip()[-200:]) for n in bad)
                raise Failure("backup-failed", "pipeline failed: " + detail)
            src.q("COMMIT")
            b.log("dump streamed (%d bytes); comparing scratch restore with source" % total)
            ssess = scratch.session()
            try:
                restored_fp = b.fingerprint(ssess)
            finally:
                ssess.close()
            problems = b.compare(source_fp, restored_fp)
            if problems:
                raise Failure("backup-verify-failed", "restore verification mismatch: " + "; ".join(problems[:5]))
            # globals (roles, no passwords), encrypted separately
            g = subprocess.run([b.tool("pg_dumpall"), "--globals-only", "--no-role-passwords", "--no-password"], stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, env=env)
            gfile = b.BACKUPS / ("production-%s.globals.sql.gpg" % ts)
            if g.returncode == 0:
                e = subprocess.run(["gpg", "--batch", "--yes", "--trust-model", "always", "--encrypt", "--recipient", fpr, "--output", str(gfile)],
                                   input=g.stdout, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                if e.returncode != 0:
                    gfile = None
            else:
                gfile = None
            lp = subprocess.run(["gpg", "--batch", "--list-packets", "--list-only", str(part)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if lp.returncode != 0 or part.stat().st_size == 0:
                raise Failure("backup-failed", "encrypted file is not a valid OpenPGP message")
            digest = b.sha256_file(part)
            os.replace(str(part), str(final))
            os.chmod(str(final), 0o640)
            (b.BACKUPS / ("production-%s.sha256" % ts)).write_text("%s  %s\n" % (digest, final.name))
            manifest = {
                "format": 1, "created_at": ts, "database": b.DB, "server_version": version, "pg_dump_version": b.tool("pg_dump"),
                "file": final.name, "size_bytes": final.stat().st_size, "sha256": digest, "encrypted_for": fpr,
                "globals_file": gfile.name if gfile else None, "dump_stream_bytes": total, "duration_s": round(time.time() - t0, 1),
                "snapshot_consistent": True, "tables": source_fp["tables"], "constraints": source_fp["constraints"],
                "indexes": source_fp["indexes"], "sequences": source_fp["sequences"],
                "verified": {"ok": True, "method": "pg_restore of the same stream into a scratch cluster; per-table row counts and md5 compared",
                             "tables_compared": len(source_fp["tables"]), "rows": sum(t["rows"] for t in source_fp["tables"].values())},
            }
            b.atomic_json(b.BACKUPS / ("production-%s.manifest.json" % ts), manifest)
            os.chmod(str(b.BACKUPS / ("production-%s.manifest.json" % ts)), 0o640)
            return manifest
        finally:
            for p in procs:
                if p.poll() is None:
                    p.kill()
            try:
                part.unlink()
            except OSError:
                pass
            scratch.cleanup()
    finally:
        src.close()


def main(argv):
    cmd = "run"
    args = [a for a in argv if not a.startswith("--")]
    dry = "--dry-run" in argv
    if args:
        cmd = args[0]
    umask = os.umask(0o027)  # noqa: F841
    if cmd == "status":
        try:
            st = json.loads(STATUS.read_text())
        except (OSError, ValueError):
            print("no backup recorded"); return 1
        print(json.dumps(st, indent=2, sort_keys=True))
        ok = st.get("last_result") == "passed"
        if ok:
            age = b.now_utc().timestamp() - b.parse_stamp(st["last_success_at"]).timestamp()
            ok = age < 26 * 3600
        return 0 if ok else 1
    if cmd == "prune":
        prune(dry)
        return 0
    if cmd != "run":
        print(__doc__); return 2
    b.BACKUPS.mkdir(parents=True, exist_ok=True)
    b.private_dir(SCRATCH_PARENT)
    lk = None
    try:
        if not dry:
            lk = lock()
        m = run_backup(dry)
        if m:
            write_status(last_attempt_at=b.stamp(), last_result="passed", last_success_at=m["created_at"], last_file=m["file"],
                         last_error=None, rows=m["verified"]["rows"], size_bytes=m["size_bytes"])
            b.log("OK %s (%d bytes, %d tables, %d rows verified)" % (m["file"], m["size_bytes"], m["verified"]["tables_compared"], m["verified"]["rows"]))
            prune()
        return 0
    except Failure as e:
        b.log("FAILED [%s]: %s" % (e.kind, e))
        if not dry:
            write_status(last_attempt_at=b.stamp(), last_result="failed", last_error=str(e)[:500])
            b.notify(e.kind, str(e))
        return 1
    except Exception as e:  # noqa: BLE001
        b.log("FAILED: %s: %s" % (type(e).__name__, e))
        if not dry:
            write_status(last_attempt_at=b.stamp(), last_result="failed", last_error=("%s: %s" % (type(e).__name__, e))[:500])
            b.notify("backup-failed", "%s: %s" % (type(e).__name__, e))
        return 1
    finally:
        if lk is not None:
            unlock(lk)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
