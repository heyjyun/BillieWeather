"""Shared pieces of the Production backup/restore tools (stdlib only, Python 3.9+)."""
from __future__ import annotations

import datetime
import getpass
import json
import os
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path

BASE = Path(os.environ.get("BILLIE_PROD_BASE", "/Library/BillieWeather/production"))
PORT = os.environ.get("BILLIE_PROD_PG_PORT", "5433")
DB = os.environ.get("BILLIE_PROD_DB_NAME", "billie_production")
SOCK = os.environ.get("BILLIE_BACKUP_PGHOST", str(BASE / "run"))
SUPER = os.environ.get("BILLIE_BACKUP_PGUSER", "")
ROLES = ["billie_migrator", "billie_rails_runtime", "billie_identity_runtime", "billie_sync_source"]
BACKUPS = Path(os.environ.get("BILLIE_BACKUP_DIR", str(BASE / "backups" / "daily")))
STATE = BASE / "state"
NOTIFY = STATE / "notifications"


def pgbin() -> str:
    cands = [os.environ.get("BILLIE_PG_BIN", ""), "/opt/homebrew/opt/postgresql@18/bin", "/usr/local/opt/postgresql@18/bin"]
    for c in cands:
        if c and (Path(c) / "pg_dump").exists():
            return c
    w = shutil.which("pg_dump")
    if w:
        return str(Path(w).parent)
    raise SystemExit("PostgreSQL 18 binaries not found")


PGBIN = None


def tool(name: str) -> str:
    global PGBIN
    if PGBIN is None:
        PGBIN = pgbin()
    return os.path.join(PGBIN, name)


def now_utc() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def stamp(dt=None) -> str:
    return (dt or now_utc()).strftime("%Y%m%dT%H%M%SZ")


def parse_stamp(s: str):
    return datetime.datetime.strptime(s, "%Y%m%dT%H%M%SZ").replace(tzinfo=datetime.timezone.utc)


def log(msg: str) -> None:
    print("%s backup: %s" % (now_utc().strftime("%Y-%m-%dT%H:%M:%SZ"), msg), file=os.sys.stderr, flush=True)


def atomic_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(obj, indent=2, sort_keys=True) + "\n")
    os.replace(str(tmp), str(path))


def notify(kind: str, message: str, severity: str = "error", **details) -> Path:
    """Notification record for the (free) notification relay: a JSON file, never any secret."""
    NOTIFY.mkdir(parents=True, exist_ok=True)
    rec = {"kind": kind, "severity": severity, "message": message[:500], "ts": stamp(), "host": socket.gethostname(),
           "details": details, "delivered": False}
    p = NOTIFY / ("%s-%s.json" % (rec["ts"], kind))
    atomic_json(p, rec)
    return p


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


class Psql:
    """One long-lived psql session (keeps a REPEATABLE READ snapshot open)."""

    def __init__(self, host, port, dbname, user=""):
        cmd = [tool("psql"), "-X", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1", "-h", host, "-p", str(port), "-d", dbname]
        if user:
            cmd += ["-U", user]
        self.p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                  universal_newlines=True, bufsize=1, env=dict(os.environ, PGOPTIONS="-c client_min_messages=warning"))

    def q(self, sql: str):
        self.p.stdin.write(sql.rstrip().rstrip(";") + ";\n\\echo __DONE__\n")
        self.p.stdin.flush()
        rows = []
        while True:
            line = self.p.stdout.readline()
            if line == "":
                raise RuntimeError("psql exited: " + " | ".join(rows[-3:]))
            line = line.rstrip("\n")
            if line == "__DONE__":
                break
            rows.append(line)
        for r in rows:
            if r.startswith("ERROR:") or r.startswith("psql:"):
                raise RuntimeError(r)
        return rows

    def close(self):
        try:
            self.p.stdin.write("\\q\n")
            self.p.stdin.flush()
        except OSError:
            pass
        try:
            self.p.wait(timeout=20)
        except subprocess.TimeoutExpired:
            self.p.kill()


SESSION_SETUP = ["SET TimeZone='UTC'", "SET extra_float_digits=1", "SET DateStyle='ISO, MDY'", "SET bytea_output='hex'",
                 "SET IntervalStyle='postgres'"]

TABLES_SQL = ("SELECT format('%I.%I', n.nspname, c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace "
              "WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') "
              "AND n.nspname !~ '^pg_toast' ORDER BY 1")


def fingerprint(sess: Psql) -> dict:
    """Per-table row count + order-independent checksum; plus counts of constraints, indexes and sequences."""
    for s in SESSION_SETUP:
        sess.q(s)
    tables = {}
    for t in sess.q(TABLES_SQL):
        row = sess.q("SELECT count(*) || '|' || coalesce(md5(string_agg(md5(x::text), '' ORDER BY md5(x::text))), '') FROM %s x" % t)[0]
        n, h = row.split("|")
        tables[t] = {"rows": int(n), "md5": h}
    nsp = "n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_toast'"
    cons = sess.q("SELECT count(*) FROM pg_constraint k JOIN pg_namespace n ON n.oid=k.connamespace WHERE " + nsp)[0]
    idx = sess.q("SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE " + nsp)[0]
    seq = sess.q("SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='S' AND " + nsp)[0]
    return {"tables": tables, "constraints": int(cons), "indexes": int(idx), "sequences": int(seq)}


def compare(a: dict, b: dict) -> list:
    problems = []
    for k in ("constraints", "indexes", "sequences"):
        if a[k] != b[k]:
            problems.append("%s: %s vs %s" % (k, a[k], b[k]))
    for t in sorted(set(a["tables"]) | set(b["tables"])):
        x, y = a["tables"].get(t), b["tables"].get(t)
        if x != y:
            problems.append("table %s: %s vs %s" % (t, x, y))
    return problems


STALE_UNCLAIMED_S = 600


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except PermissionError:
        return True
    except (OSError, ValueError):
        return False


def private_dir(p: Path) -> Path:
    """mkdir -p with mode 0700 on the leaf (scratch restores hold plaintext Production data)."""
    p.mkdir(parents=True, exist_ok=True)
    if p.is_symlink() or os.lstat(str(p)).st_uid != os.getuid():
        raise SystemExit("%s must be a directory owned by %s" % (p, getpass.getuser()))
    os.chmod(str(p), 0o700)
    return p


def purge_stale_scratch(parent: Path) -> list:
    """Remove scratch-* clusters left by a crashed backup/restore: their creating process (owner.pid) is gone, or they
    have no owner.pid and are older than 10 minutes. A postmaster still running in one is stopped first."""
    removed = []
    if not parent.is_dir():
        return removed
    for d in parent.glob("scratch-*"):
        if d.is_symlink() or not d.is_dir():
            continue
        try:
            pid = int((d / "owner.pid").read_text().strip())
            if _alive(pid):
                continue
        except (OSError, ValueError):
            try:
                if time.time() - d.stat().st_mtime < STALE_UNCLAIMED_S:
                    continue
            except OSError:
                continue
        if (d / "data" / "postmaster.pid").exists():
            subprocess.run([tool("pg_ctl"), "stop", "-D", str(d / "data"), "-m", "immediate", "-w", "-t", "30"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            sock = (d / "sock").read_text().strip()
            if sock.startswith("/tmp/bw") and "/" not in sock[len("/tmp/"):]:
                shutil.rmtree(sock, ignore_errors=True)
        except OSError:
            pass
        shutil.rmtree(str(d), ignore_errors=True)
        removed.append(d.name)
    if removed:
        log("removed %d stale scratch cluster(s): %s" % (len(removed), ", ".join(removed)))
    return removed


class ScratchCluster:
    """Disposable socket-only PostgreSQL cluster for restore verification, under a 0700 parent directory."""

    def __init__(self, parent: Path):
        private_dir(parent)
        purge_stale_scratch(parent)
        self.dir = Path(tempfile.mkdtemp(prefix="scratch-", dir=str(parent)))
        (self.dir / "owner.pid").write_text(str(os.getpid()))
        self.sock = tempfile.mkdtemp(prefix="bw", dir="/tmp")          # short path: unix socket limit
        (self.dir / "sock").write_text(self.sock)
        self.port = free_port()
        self.started = False
        # superuser named like the source cluster owner, so objects owned by it restore without a missing-role error
        self.user = SUPER or getpass.getuser()

    def start(self):
        data = self.dir / "data"
        subprocess.run([tool("initdb"), "-D", str(data), "-A", "trust", "--encoding=UTF8", "--locale=en_US.UTF-8", "-U", self.user],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        opts = ("-c listen_addresses= -c unix_socket_directories=%s -c port=%d -c fsync=off -c synchronous_commit=off "
                "-c full_page_writes=off -c max_connections=20 -c shared_buffers=128MB -c wal_level=minimal -c max_wal_senders=0"
                % (self.sock, self.port))
        subprocess.run([tool("pg_ctl"), "start", "-D", str(data), "-w", "-t", "60", "-l", str(self.dir / "log"), "-o", opts],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.started = True
        sql = "".join("CREATE ROLE %s NOLOGIN;\n" % r for r in ROLES) + "CREATE DATABASE verify OWNER billie_migrator TEMPLATE template0 ENCODING 'UTF8';\n"
        subprocess.run([tool("psql"), "-X", "-q", "-h", self.sock, "-p", str(self.port), "-U", self.user, "-d", "postgres"],
                       input=sql, universal_newlines=True, check=True, stdout=subprocess.DEVNULL)

    def restore_cmd(self):
        return [tool("pg_restore"), "--exit-on-error", "--no-password", "-h", self.sock, "-p", str(self.port), "-U", self.user, "-d", "verify"]

    def session(self) -> Psql:
        return Psql(self.sock, self.port, "verify", self.user)

    def cleanup(self):
        if self.started:
            subprocess.run([tool("pg_ctl"), "stop", "-D", str(self.dir / "data"), "-m", "immediate", "-w"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        shutil.rmtree(str(self.dir), ignore_errors=True)
        shutil.rmtree(self.sock, ignore_errors=True)


def recipient() -> str:
    r = os.environ.get("BILLIE_BACKUP_GPG_RECIPIENT", "")
    if r:
        return r
    cfg = Path(os.environ.get("BILLIE_BACKUP_CONFIG", str(Path.home() / ".billieweather-backup" / "config")))
    if cfg.exists():
        for line in cfg.read_text().splitlines():
            if line.startswith("BILLIE_BACKUP_GPG_RECIPIENT="):
                return line.split("=", 1)[1].strip().strip("'\"")
    return ""


def gpg_fingerprint(rec: str) -> str:
    r = subprocess.run(["gpg", "--batch", "--with-colons", "--fingerprint", rec], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                       universal_newlines=True)
    for line in r.stdout.splitlines():
        if line.startswith("fpr:"):
            return line.split(":")[9]
    return ""


def sha256_file(p: Path) -> str:
    import hashlib
    h = hashlib.sha256()
    with open(str(p), "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()
