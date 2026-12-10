"""Shared helpers for the agent tests: a disposable PostgreSQL 18 cluster and an in-process fake coordinator that
speaks the Worker control API (HMAC, nonce, timestamp window, strictly increasing heartbeat timestamps) with the
coordinator's lease/seal/reconcile rules (ops/cloudflare/coordinator.mjs). Synthetic data only."""
import hashlib
import hmac
import json
import os
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

LP = Path(os.environ["FD08_TREE"]) / "ops" / "local-production"
AGENT_DIR = LP / "agent"
PG_BIN = Path(next((p for p in (os.environ.get("BILLIE_PG_BIN", ""), "/opt/homebrew/Cellar/postgresql@18/18.7/bin", "/opt/homebrew/opt/postgresql@18/bin",
                                "/usr/local/opt/postgresql@18/bin") if p and Path(p, "initdb").exists()), "/nonexistent"))
HAVE_PG = (PG_BIN / "initdb").exists()
KEY = "k" * 48
PREFIX = "/__billie/edge/v1/"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Cluster:
    def __init__(self, name, logical=True):
        self.root = Path(tempfile.mkdtemp(prefix="ba-%s-" % name, dir=os.environ.get("FD08_TMP", "/tmp")))
        self.dir = self.root / "d"
        self.port = free_port()
        subprocess.run([str(PG_BIN / "initdb"), "-D", str(self.dir), "-U", "postgres", "--auth=trust", "-E", "UTF8",
                        "--locale=en_US.UTF-8"], check=True, capture_output=True)
        conf = ("port=%d\nlisten_addresses='127.0.0.1'\nunix_socket_directories='%s'\ntrack_commit_timestamp=on\n"
                "max_connections=60\n" % (self.port, self.root))
        if logical:
            conf += "wal_level=logical\nmax_replication_slots=6\nmax_wal_senders=6\nmax_slot_wal_keep_size=64MB\n"
        with open(self.dir / "postgresql.conf", "a") as fh:
            fh.write(conf)
        subprocess.run([str(PG_BIN / "pg_ctl"), "-D", str(self.dir), "-l", str(self.root / "log"), "-w", "start"],
                       check=True, capture_output=True)
        self.sock = str(self.root)

    def dsn(self, db="postgres", user="postgres"):
        return "host=%s port=%d dbname=%s user=%s" % (self.sock, self.port, db, user)

    def url(self, db="postgres", user="postgres"):
        return "postgresql://%s@127.0.0.1:%d/%s" % (user, self.port, db)

    def sql(self, q, *a, db="postgres", user="postgres"):
        import psycopg
        with psycopg.connect(self.dsn(db, user), autocommit=True,
                             options="-c default_transaction_read_only=off") as c:
            cur = c.execute(q, a or None)
            return cur.fetchall() if cur.description else None

    def stop(self):
        subprocess.run([str(PG_BIN / "pg_ctl"), "-D", str(self.dir), "-m", "immediate", "-w", "stop"], capture_output=True)
        shutil.rmtree(self.root, ignore_errors=True)


PROD_SCHEMA = """
CREATE SCHEMA identity AUTHORIZATION billie_migrator; CREATE SCHEMA billie_release AUTHORIZATION billie_migrator;
SET ROLE billie_migrator;
CREATE TABLE public.accounts (id bigserial PRIMARY KEY, owner text NOT NULL, balance numeric(14,2) NOT NULL DEFAULT 0);
CREATE TABLE public.transactions (id bigserial PRIMARY KEY, account_id bigint NOT NULL REFERENCES public.accounts(id),
                                  amount numeric(14,2) NOT NULL, writer text, at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE identity.users (email text PRIMARY KEY, name text);
CREATE TABLE billie_release.target (id int PRIMARY KEY, marker text);
CREATE TABLE public.schema_migrations (version varchar PRIMARY KEY);
INSERT INTO public.schema_migrations VALUES ('20261201000000'), ('20261208160000');
CREATE TABLE identity.schema_migrations (version varchar(64) PRIMARY KEY);
INSERT INTO identity.schema_migrations VALUES ('0001_init'), ('0002_more');
GRANT USAGE ON SCHEMA identity TO billie_identity_runtime;
GRANT SELECT, INSERT, UPDATE ON public.accounts, public.transactions TO billie_rails_runtime;
GRANT SELECT (id, owner) ON public.accounts TO billie_identity_runtime;
GRANT USAGE ON SEQUENCE public.accounts_id_seq, public.transactions_id_seq TO billie_rails_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON identity.users TO billie_identity_runtime;
RESET ROLE;
"""


FENCE_SQL = """CREATE TABLE billie_release.write_fence (id int PRIMARY KEY CHECK (id = 1), epoch bigint NOT NULL,
  writer text NOT NULL, updated_at timestamptz); INSERT INTO billie_release.write_fence VALUES (1, 1, 'local', now());"""


def make_prod(cluster, with_slot=True, data=True):
    """Roles, database billie_production (owner billie_migrator), schema, grants, publication + slot."""
    cluster.sql("""DO $$ BEGIN
        CREATE ROLE billie_migrator LOGIN; CREATE ROLE billie_rails_runtime LOGIN; CREATE ROLE billie_identity_runtime LOGIN;
        CREATE ROLE psql_human LOGIN; END $$""")
    cluster.sql("CREATE DATABASE billie_production OWNER billie_migrator TEMPLATE template0 ENCODING 'UTF8'")
    cluster.sql("REVOKE ALL ON DATABASE billie_production FROM PUBLIC")
    cluster.sql("GRANT CONNECT ON DATABASE billie_production TO billie_migrator, billie_rails_runtime, "
                "billie_identity_runtime, psql_human")
    cluster.sql("CREATE EXTENSION pgcrypto", db="billie_production")
    cluster.sql(PROD_SCHEMA, db="billie_production")
    cluster.sql("GRANT USAGE ON SCHEMA public TO psql_human; GRANT INSERT, SELECT ON public.transactions TO psql_human; "
                "GRANT USAGE ON SEQUENCE public.transactions_id_seq TO psql_human", db="billie_production")
    if data:
        cluster.sql("INSERT INTO public.accounts(owner, balance) SELECT 'synthetic ' || g, g FROM generate_series(1, 20) g",
                    db="billie_production")
        cluster.sql("INSERT INTO identity.users SELECT 'u' || g || '@example.invalid', 'n' || g FROM generate_series(1, 5) g",
                    db="billie_production")
    if not with_slot:          # the Neon stand-in: standby-only write fence (ops/local-production/sync/fence.sql)
        cluster.sql(FENCE_SQL, db="billie_production")
    if with_slot:
        cluster.sql("CREATE PUBLICATION billie_standby FOR TABLES IN SCHEMA public, identity, billie_release",
                    db="billie_production")
        cluster.sql("SELECT pg_create_logical_replication_slot('billie_neon_standby', 'pgoutput')", db="billie_production")


def agent_env(cluster, base, coord_url, **extra):
    env = {
        "BILLIE_PROD_BASE": str(base),
        "BILLIE_AGENT_PG_DSN": cluster.dsn("billie_production"),
        "BILLIE_COORDINATOR_URL": coord_url,
        "BILLIE_COORDINATOR_HMAC_KEY": KEY,
        "BILLIE_AGENT_HEARTBEAT_MS": "500",
        "BILLIE_AGENT_LEASE_SAFETY_MS": "1000",
        "BILLIE_AGENT_FENCE_LEAD_MS": "1500",
        "BILLIE_AGENT_HTTP_TIMEOUT_S": "1.0",
        "BILLIE_AGENT_TICK_S": "0.1",
        "BILLIE_AGENT_OSASCRIPT": "0",
        "BILLIE_AGENT_JOBS": "0",
        "BILLIE_PG_BIN": str(PG_BIN),
    }
    env.update({k: str(v) for k, v in extra.items()})
    return env


# ---------------------------------------------------------------- fake coordinator
class FakeCoordinator:
    def __init__(self, lease_ms=6000, key=KEY):
        self.key = key
        self.lease_ms = lease_ms
        self.lock = threading.Lock()
        self.epoch, self.writer, self.mode = 1, "local", "normal"
        self.lease_expires = None
        self.last_grant_at = None
        self.sealed = None
        self.last_ts = 0
        self.nonces = set()
        self.heartbeats = []           # (server_wall, body, answer)
        self.reconciles = []
        self.down = None               # None | "503" | "hang" | "refuse"
        self.force_epoch = None        # answer with this epoch (stale-epoch test)
        self.healthy_override = True
        fc = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, status, body):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def _handle(self, method):
                down = fc.down
                if down == "hang":
                    time.sleep(5)
                    self.close_connection = True
                    return
                if down == "refuse":
                    self.close_connection = True
                    return
                if down == "503":
                    return self._send(503, {"ok": False})
                n = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(n) if n else b""
                if not self.path.startswith(PREFIX):
                    return self._send(404, {"ok": False})
                name = self.path[len(PREFIX):]
                ts = self.headers.get("x-billie-timestamp", "")
                nonce = self.headers.get("x-billie-nonce", "")
                sig = self.headers.get("x-billie-signature", "")
                s = "BILLIE-EDGE-V1\n%s\n%s\n%s\n%s\n%s" % (method, self.path, ts, nonce, hashlib.sha256(raw).hexdigest())
                good = hmac.new(fc.key.encode(), s.encode(), hashlib.sha256).hexdigest()
                if not (len(ts) == 13 and ts.isdigit() and abs(int(ts) - time.time() * 1000) <= 60000
                        and hmac.compare_digest(sig, good)):
                    return self._send(401, {"ok": False, "error": "unauthorized"})
                with fc.lock:
                    if nonce in fc.nonces:
                        return self._send(401, {"ok": False, "error": "replayed nonce"})
                    fc.nonces.add(nonce)
                    body = json.loads(raw.decode()) if raw else {}
                    if name == "heartbeat" and method == "POST":
                        return self._send(*fc.heartbeat(body, int(ts)))
                    if name == "reconciled" and method == "POST":
                        return self._send(*fc.reconciled(body))
                    if name == "status" and method == "GET":
                        return self._send(200, fc.public())
                return self._send(404, {"ok": False})

            def do_POST(self):
                self._handle("POST")

            def do_GET(self):
                self._handle("GET")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.server.daemon_threads = True
        self.url = "http://127.0.0.1:%d%s" % (self.server.server_address[1], PREFIX)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def public(self):
        return {"ok": True, "epoch": self.epoch, "writer": self.writer, "mode": self.mode, "sealed": self.sealed,
                "lease_expires": self.lease_expires, "server_time": int(time.time() * 1000)}

    def heartbeat(self, body, ts):
        if ts <= self.last_ts:
            return 409, {"ok": False, "error": "stale or reordered heartbeat"}
        self.last_ts = ts
        now = time.time()
        will_grant = body.get("renew") is True and self.mode == "normal" and self.writer == "local"
        commit = body.get("last_local_commit_lsn")
        if body.get("writable") is False and commit and not will_grant:
            self.sealed = {"lsn": commit, "at": now} if self.sealed is None else self.sealed
        granted = False
        if will_grant:
            self.lease_expires = now + self.lease_ms / 1000.0
            self.last_grant_at = now
            self.sealed = None
            granted = True
        ans = {"ok": True, "epoch": self.force_epoch if self.force_epoch is not None else self.epoch,
               "writer": self.writer, "mode": self.mode, "lease_granted": granted,
               "lease_ms": self.lease_ms if granted else 0, "lease_expires": self.lease_expires,
               "server_time": int(now * 1000), "reconcile_required": self.mode == "failback", "transitions": []}
        self.heartbeats.append((now, body, ans))
        return 200, ans

    def reconciled(self, body):
        if self.mode != "failback":
            return 409, {"ok": False, "error": "not in failback", "mode": self.mode}
        if body.get("epoch") != self.epoch:
            return 409, {"ok": False, "error": "epoch mismatch", "epoch": self.epoch}
        if body.get("status") != "complete":
            return 400, {"ok": False, "error": "status must be complete"}
        self.reconciles.append(body)
        self.epoch += 1
        self.mode, self.writer = "normal", "local"
        return 200, dict(self.public(), transitions=[{"type": "failback-complete"}])

    def set(self, **kw):
        with self.lock:
            for k, v in kw.items():
                setattr(self, k, v)

    def close(self):
        self.server.shutdown()
        self.server.server_close()
