"""`billie-production failback`: reconcile Cloud's writes back to local Production (FAILOVER_PROTOCOL.md 7.8).

Only when the coordinator is in mode `failback` (Cloud wrote during failover and is fenced by the coordinator).
Order:
  0. schema gate (owner decision D5): local and Neon schema identity (Rails + Identity migrations, structural
     fingerprint) must be EQUAL, else refuse before anything is touched; the new copy is compared with Neon again;
  1. take $BASE/state/failback.lock (the agent then pauses sync, jobs and backups and never opens the gate);
  2. close the local write fence;
  3. Neon fence row: UPDATE billie_release.write_fence SET epoch = E, writer = 'none' WHERE epoch < E. The row lock
     waits for in-flight Cloud writes; none can commit afterwards (section 8.5). Without the table (app changes not
     deployed) refuse, unless --allow-missing-fence, which waits out the Cloud Run request timeout instead;
  4. refuse if the local slot still holds published commits that Neon never applied (they would be discarded);
  5. full copy Neon -> a NEW local database (pg_dump | pg_restore, no plaintext file, Neon's billie_standby
     schema and the standby-only billie_release.write_fence excluded), ownership and grants copied from the live database;
  6. verify against Neon: per-table row count + content md5 (neon_sync's digest), sequences, validated foreign
     keys, and an ownership/ACL fingerprint equal to the live database;
  7. swap atomically under the freeze: ALLOW_CONNECTIONS false, terminate, rename live -> <db>_prefb<E>_<ts>
     and new -> <db> in one transaction. The previous database is kept (never dropped);
  8. drop the old slot (it belongs to the renamed database), `neon_sync setup` on the new database, set Neon's
     applied_lsn to the new slot's start, verify again;
  9. POST reconciled {epoch: E, status: complete, ...}; the agent's next heartbeat gets a lease and opens the gate.
On any failure before 9: nothing is reconciled, Cloud stays fenced, the owner is notified; the new database is
kept for inspection.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
import urllib.parse

import psycopg
from psycopg import sql

from . import control as ctl
from . import db, fence, util


class FailbackError(Exception):
    pass


def pg_bin(name):
    for d in (os.environ.get("BILLIE_PG_BIN", ""), "/opt/homebrew/opt/postgresql@18/bin", "/usr/local/opt/postgresql@18/bin"):
        if d and os.path.exists(os.path.join(d, name)):
            return os.path.join(d, name)
    return name


def libpq_env(url):
    """A postgres URL as libpq environment variables, so no password appears on a command line."""
    u = urllib.parse.urlsplit(url)
    if u.scheme not in ("postgres", "postgresql"):
        raise FailbackError("target must be a postgresql:// URL")
    env = {}
    if u.hostname:
        env["PGHOST"] = u.hostname
    if u.port:
        env["PGPORT"] = str(u.port)
    if u.username:
        env["PGUSER"] = urllib.parse.unquote(u.username)
    if u.password:
        env["PGPASSWORD"] = urllib.parse.unquote(u.password)
    if u.path and u.path != "/":
        env["PGDATABASE"] = urllib.parse.unquote(u.path[1:])
    for k, v in urllib.parse.parse_qsl(u.query):
        m = {"sslmode": "PGSSLMODE", "channel_binding": "PGCHANNELBINDING", "options": "PGOPTIONS",
             "connect_timeout": "PGCONNECT_TIMEOUT", "sslrootcert": "PGSSLROOTCERT"}.get(k)
        if m:
            env[m] = v
    return env


def _schema_compat(cfg):
    from .agent import _load_schema_compat
    return _load_schema_compat(cfg)


def schema_gate(cfg, ns, local_conn, neon_conn):
    """Raise FailbackError unless the local and Neon schemas are verified equal. Returns the shared schema id."""
    sc = _schema_compat(cfg)
    verdict = sc.compare(sc.snapshot(local_conn, ns, with_versions=True), sc.snapshot(neon_conn, ns, with_versions=True), "Neon")
    if not verdict["ok"]:
        raise FailbackError("schema compatibility not verified (%s): %s" % (verdict["relation"], "; ".join(verdict["reasons"])[:400]))
    return sc.snapshot(local_conn, ns)["id"]


def _neon_sync_module(cfg):
    sys.path.insert(0, str(cfg.lp_dir / "sync"))
    import neon_sync  # noqa: E402
    return neon_sync


def acl_fingerprint(conn, schemas):
    """Owner and ACL of every schema, relation, sequence and function in `schemas`, plus column ACLs."""
    rows = conn.execute(
        """SELECT 'n:' || n.nspname, pg_get_userbyid(n.nspowner), COALESCE(n.nspacl::text, '') FROM pg_namespace n
            WHERE n.nspname = ANY(%(s)s)
           UNION ALL
           SELECT c.relkind::text || ':' || n.nspname || '.' || c.relname, pg_get_userbyid(c.relowner), COALESCE(c.relacl::text, '')
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = ANY(%(s)s) AND c.relkind IN ('r','p','v','m','S','f')
              AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                                AND d.deptype = 'e')
           UNION ALL
           SELECT 'a:' || n.nspname || '.' || c.relname || '.' || a.attname, '', a.attacl::text
             FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = ANY(%(s)s) AND a.attacl IS NOT NULL AND a.attnum > 0
           UNION ALL
           SELECT 'f:' || n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
                  pg_get_userbyid(p.proowner), COALESCE(p.proacl::text, '')
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = ANY(%(s)s)
              AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                                AND d.deptype = 'e')
           UNION ALL
           SELECT 'x:' || e.extname, e.extversion, '' FROM pg_extension e
           ORDER BY 1""", {"s": list(schemas)}).fetchall()
    return {r[0]: (r[1], r[2]) for r in rows}


def sequences(conn, schemas):
    return {"%s.%s" % (r[0], r[1]): (r[2], r[3]) for r in conn.execute(
        "SELECT schemaname, sequencename, last_value, last_value IS NOT NULL FROM pg_sequences WHERE schemaname = ANY(%s)",
        (list(schemas),)).fetchall()}


def constraints(conn, schemas, exclude=()):
    """(count, not validated) of FK/PK/unique/check constraints, without standby-only tables."""
    return conn.execute(
        """SELECT count(*), count(*) FILTER (WHERE NOT convalidated) FROM pg_constraint c
             JOIN pg_namespace n ON n.oid = c.connamespace
             LEFT JOIN pg_class r ON r.oid = c.conrelid
            WHERE n.nspname = ANY(%s) AND c.contype IN ('f','p','u','c')
              AND (r.oid IS NULL OR (n.nspname || '.' || r.relname) <> ALL(%s))""",
        (list(schemas), list(exclude))).fetchone()


def compare_data(ns, a, b):
    """Per-table digest a vs b over the replicated schemas. Returns (tables, rows, mismatched)."""
    _, tabs_a = ns.fingerprint(a)
    _, tabs_b = ns.fingerprint(b)
    bad = sorted(t for t in set(tabs_a) | set(tabs_b) if tabs_a.get(t) != tabs_b.get(t))
    rows = 0
    for full in sorted(set(tabs_a) & set(tabs_b)):
        s, t = full.split(".", 1)
        da, dbb = ns.table_digest(a, s, t), ns.table_digest(b, s, t)
        rows += da[0]
        if da != dbb:
            bad.append(full)
    return len(tabs_a), rows, sorted(set(bad))


class Failback:
    def __init__(self, cfg, control, log, notifier, out=print):
        self.cfg, self.control, self.log, self.notifier, self.out = cfg, control, log, notifier, out
        self.ns = None

    def step(self, msg, **kw):
        self.out("failback: " + msg)
        self.log("failback-step", msg=msg, **kw)

    def run(self, dry_run=False, allow_missing_fence=False, drain_s=310, yes=False):
        cfg = self.cfg
        if not cfg.sync_target_url:
            raise FailbackError("BILLIE_SYNC_TARGET_URL (Neon) is not configured")
        st = self.control.status()
        mode, epoch = st.get("mode"), st.get("epoch")
        self.step("coordinator mode=%s writer=%s epoch=%s" % (mode, st.get("writer"), epoch))
        if mode != "failback":
            raise FailbackError("coordinator is not in mode failback (mode %s); nothing to reconcile" % mode)
        epoch = int(epoch)
        self.ns = _neon_sync_module(cfg)
        schemas = list(self.ns.SCHEMAS)
        with db.connect(cfg.pg_dsn) as loc:
            live = loc.execute("SELECT current_database()").fetchone()[0]
            live_size = loc.execute("SELECT pg_database_size(current_database())").fetchone()[0]
        with psycopg.connect(cfg.sync_target_url, autocommit=True, connect_timeout=20) as neon:
            neon_size = neon.execute("SELECT pg_database_size(current_database())").fetchone()[0]
            has_fence = bool(neon.execute("SELECT to_regclass('billie_release.write_fence')").fetchone()[0])
            with db.connect(cfg.pg_dsn, rw=False) as loc2:
                schema_id = schema_gate(cfg, self.ns, loc2, neon)
        self.step("schema gate: local and Neon schemas are equal (id %s)" % schema_id)
        free = util.read_json(cfg.state / "monitor.json", {}) or {}
        import shutil
        free_b = shutil.disk_usage(str(cfg.base if cfg.base.exists() else "/")).free
        need = 3 * max(neon_size, live_size)
        new_db = "%s_fb%d_%s" % (live, epoch, time.strftime("%Y%m%d%H%M%S", time.gmtime()))
        old_db = "%s_prefb%d_%s" % (live, epoch, time.strftime("%Y%m%d%H%M%S", time.gmtime()))
        plan = ["lock %s" % (cfg.state / "failback.lock"), "close local write fence",
                ("Neon: UPDATE billie_release.write_fence SET epoch=%d, writer='none' WHERE epoch < %d" % (epoch, epoch))
                if has_fence else ("Neon has no write_fence table: %s" % (
                    "wait %d s for in-flight Cloud requests" % drain_s if allow_missing_fence else "REFUSE (use --allow-missing-fence)")),
                "check the local slot holds no unapplied local commits",
                "copy Neon (%d MB) -> new local database %s" % (neon_size // 2**20, new_db),
                "copy ownership/grants from %s, verify data, sequences, constraints, ACLs" % live,
                "swap: %s -> %s, %s -> %s (old database kept)" % (live, old_db, new_db, live),
                "re-create publication/slot (neon_sync setup), set Neon applied_lsn, verify",
                "POST reconciled {epoch: %d}" % epoch]
        for p in plan:
            self.step(("(dry-run) " if dry_run else "plan: ") + p)
        if free_b < need:
            raise FailbackError("not enough free disk: %d MB free, need %d MB" % (free_b // 2**20, need // 2**20))
        if not has_fence and not allow_missing_fence:
            raise FailbackError("Neon has no billie_release.write_fence; refusing (in-flight Cloud writes are not fenced)")
        if dry_run:
            return {"ok": True, "dry_run": True, "epoch": epoch, "plan": plan}
        lock = cfg.state / "failback.lock"
        try:
            fd = os.open(str(lock), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o640)
        except FileExistsError:
            raise FailbackError("another failback holds %s" % lock)
        with os.fdopen(fd, "w") as fh:
            fh.write(json.dumps({"pid": os.getpid(), "epoch": epoch, "at": util.iso()}))
        try:
            return self._run(epoch, live, new_db, old_db, schemas, has_fence, drain_s)
        except Exception as e:
            self.notifier.notify("failback-failed", "failback reconciliation failed: %s" % str(e)[:300], "critical",
                                 key="%d:%s" % (epoch, type(e).__name__))
            raise
        finally:
            try:
                lock.unlink()
            except OSError:
                pass

    def _run(self, epoch, live, new_db, old_db, schemas, has_fence, drain_s):
        cfg, ns = self.cfg, self.ns
        res = fence.close(cfg, "failback reconciliation", log=self.log)
        if not res["sealed"]:
            raise FailbackError("local fence is not sealed: %s" % json.dumps(res, default=str))
        self.step("local write fence closed (%d backends terminated)" % res["terminated"])
        with psycopg.connect(cfg.sync_target_url, connect_timeout=20) as neon:
            if has_fence:
                neon.execute("UPDATE billie_release.write_fence SET epoch = %s, writer = 'none' WHERE epoch < %s", (epoch, epoch))
                neon.commit()
                row = neon.execute("SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1").fetchone()
                neon.commit()
                if not row or row[0] < epoch or row[1] == "cloud":
                    raise FailbackError("Neon write fence not taken (row %r)" % (row,))
                self.step("Neon write fence at epoch %s writer %s" % row)
            else:
                self.step("no Neon write fence: waiting %d s for in-flight Cloud requests" % drain_s)
                time.sleep(drain_s)
            applied = neon.execute("SELECT applied_lsn::text FROM billie_standby.sync_state WHERE id = 1").fetchone()
            neon.commit()
        applied_lsn = util.lsn_int(applied[0]) if applied else 0
        # 4. unapplied local commits?
        with db.connect(cfg.pg_dsn) as loc:
            info = db.slot_info(loc, cfg.sync_slot)
            if info is not None:
                rows = loc.execute(
                    "SELECT data FROM pg_logical_slot_peek_binary_changes(%s, NULL, NULL, 'proto_version', '1', "
                    "'publication_names', %s) WHERE get_byte(data, 0) = 67", (cfg.sync_slot, cfg.sync_publication)).fetchall()
                import struct
                pending = [struct.unpack(">Q", bytes(r[0])[10:18])[0] for r in rows]
                lost = [p for p in pending if p > applied_lsn]
                if lost:
                    raise FailbackError("%d local commits after Neon's applied LSN %s are not in Neon; refusing to "
                                        "discard them" % (len(lost), util.lsn_str(applied_lsn)))
            owner = loc.execute("SELECT pg_get_userbyid(datdba), datcollate, datctype FROM pg_database WHERE datname = %s",
                                (live,)).fetchone()
        # 5. copy Neon -> new database
        with db.connect(cfg.pg_dsn, dbname="postgres") as adm:
            adm.execute(sql.SQL("CREATE DATABASE {} OWNER {} ENCODING 'UTF8' LC_COLLATE {} LC_CTYPE {} TEMPLATE template0").format(
                sql.Identifier(new_db), sql.Identifier(owner[0]), sql.Literal(owner[1]), sql.Literal(owner[2])))
        self.step("created %s; copying Neon" % new_db)
        nenv = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
        nenv.update(libpq_env(cfg.sync_target_url))
        dump = subprocess.Popen([pg_bin("pg_dump"), "-Fc", "--no-owner", "--no-privileges", "--exclude-schema=billie_standby",
                                 "--exclude-table=billie_release.write_fence",
                                 "--no-publications", "--no-subscriptions"], env=nenv, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE)
        lenv = dict(os.environ, PGOPTIONS="-c default_transaction_read_only=off")
        for k in ("PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE"):
            lenv.pop(k, None)
        rest = subprocess.run([pg_bin("pg_restore"), "--no-owner", "--no-privileges", "--exit-on-error",
                               "--role=%s" % owner[0], "-d", "%s dbname=%s" % (cfg.pg_dsn, new_db)],
                              stdin=dump.stdout, env=lenv, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              universal_newlines=True)
        dump.stdout.close()
        derr = dump.stderr.read().decode(errors="replace")
        drc = dump.wait()
        if drc != 0 or rest.returncode != 0:
            raise FailbackError("copy failed (pg_dump %s, pg_restore %s): %s" % (
                drc, rest.returncode, (derr + rest.stderr)[-400:].replace(nenv.get("PGPASSWORD") or "\0", "***")))
        # grants and ownership from the live database
        ddl = subprocess.run([pg_bin("pg_dump"), "-s", "-d", "%s dbname=%s" % (cfg.pg_dsn, live)] +
                             ["--schema=%s" % s for s in schemas], env=lenv, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             universal_newlines=True)
        if ddl.returncode != 0:
            raise FailbackError("schema dump of %s failed: %s" % (live, ddl.stderr[-300:]))
        acl = [l for l in ddl.stdout.splitlines()
               if re.match(r"^(GRANT|REVOKE|ALTER DEFAULT PRIVILEGES) ", l) or re.match(r"^ALTER .* OWNER TO .*;$", l)]
        with db.connect(cfg.pg_dsn, dbname=new_db) as nd:
            with nd.transaction():
                for stmt in acl:
                    nd.execute(stmt)
        with db.connect(cfg.pg_dsn, dbname="postgres") as adm:
            dacl = adm.execute("""SELECT pg_get_userbyid(a.grantee), a.privilege_type
                                    FROM pg_database d, aclexplode(d.datacl) a WHERE d.datname = %s AND a.grantee <> 0""",
                               (live,)).fetchall()
            public = adm.execute("""SELECT count(*) FROM pg_database d, aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a
                                     WHERE d.datname = %s AND a.grantee = 0""", (live,)).fetchone()[0]
            if not public:
                adm.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(new_db)))
            for grantee, priv in dacl:
                adm.execute(sql.SQL("GRANT {} ON DATABASE {} TO {}").format(sql.SQL(priv), sql.Identifier(new_db), sql.Identifier(grantee)))
        self.step("copied; applied %d ownership/grant statements" % len(acl))
        # 6. verify
        checks = self._verify(new_db, live, schemas)
        self.step("verified: %s" % ", ".join(checks))
        # 7. swap
        self._swap(live, new_db, old_db)
        self.step("swapped: %s is now the Neon copy; previous database kept as %s" % (live, old_db))
        fence.close(cfg, "failback reconciliation (after swap)", log=self.log)   # lease row in the new database
        # 8. slot and standby
        with db.connect(cfg.pg_dsn, dbname="postgres") as adm:
            adm.execute("SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots WHERE slot_name = %s",
                        (cfg.sync_slot,))
        # Publication and slot are created here with an agent (read-write) session: the fence keeps the cluster
        # read-only, and neon_sync's own connections set explicit options. `setup` then finds both and only
        # (re)creates the Neon state table.
        with db.connect(cfg.pg_dsn) as loc:
            if not loc.execute("SELECT 1 FROM pg_publication WHERE pubname = %s", (cfg.sync_publication,)).fetchone():
                loc.execute(sql.SQL("CREATE PUBLICATION {} FOR TABLES IN SCHEMA {}").format(
                    sql.Identifier(cfg.sync_publication), sql.SQL(", ").join(map(sql.Identifier, schemas))))
            loc.execute("SELECT pg_create_logical_replication_slot(%s, 'pgoutput')", (cfg.sync_slot,))
        senv = dict(os.environ, BILLIE_SYNC_SOURCE_URL=cfg.sync_source_url or cfg.pg_dsn,
                    BILLIE_SYNC_TARGET_URL=cfg.sync_target_url, BILLIE_SYNC_SLOT=cfg.sync_slot,
                    BILLIE_SYNC_PUBLICATION=cfg.sync_publication, PGOPTIONS="-c default_transaction_read_only=off")
        script = str(cfg.lp_dir / "sync" / "neon_sync.py")
        p = subprocess.run([sys.executable, script, "setup"], env=senv, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           universal_newlines=True)
        if p.returncode != 0:
            raise FailbackError("neon_sync setup failed: %s" % p.stderr[-300:])
        start_lsn = json.loads(p.stdout.strip().splitlines()[-1])["start_lsn"]
        with db.connect(cfg.pg_dsn) as loc:
            fp, _ = ns.fingerprint(loc)
        with psycopg.connect(cfg.sync_target_url, connect_timeout=20) as neon:
            neon.execute("UPDATE billie_standby.sync_state SET applied_lsn = %s::pg_lsn, applied_at = now(), "
                         "schema_fingerprint = %s WHERE id = 1", (start_lsn, fp))
            neon.commit()
        p = subprocess.run([sys.executable, script, "verify"], env=senv, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           universal_newlines=True)
        if p.returncode != 0:
            raise FailbackError("post-swap verify failed: %s" % (p.stdout.strip()[-300:] or p.stderr[-300:]))
        vres = json.loads(p.stdout.strip().splitlines()[-1])
        self.step("standby re-seeded at %s; verify ok (%s tables, %s rows)" % (start_lsn, vres.get("tables"), vres.get("rows")))
        # 9. reconciled
        body = {"epoch": epoch, "status": "complete", "neon_lsn": start_lsn, "rows_replayed": vres.get("rows"),
                "checks_passed": checks + ["post-swap-verify"]}
        last = None
        for _ in range(30):
            try:
                ans = self.control.reconciled(body)
                self.step("reconciled: coordinator mode=%s writer=%s epoch=%s" % (ans.get("mode"), ans.get("writer"), ans.get("epoch")))
                self.notifier.notify("failback-complete", "failback reconciled at epoch %s" % ans.get("epoch"), "info",
                                     key=str(ans.get("epoch")))
                return {"ok": True, "epoch": epoch, "new_epoch": ans.get("epoch"), "kept_database": old_db,
                        "start_lsn": start_lsn, "rows": vres.get("rows"), "checks": body["checks_passed"]}
            except ctl.ControlError as e:
                last = e
                if e.status == 409 and isinstance(e.body, dict) and e.body.get("error") == "local not healthy":
                    time.sleep(10)
                    continue
                raise FailbackError("reconciled refused: %s %s" % (e.status, e.body))
        raise FailbackError("reconciled refused: %s %s" % (last.status, last.body))

    def _verify(self, new_db, live, schemas):
        cfg, ns = self.cfg, self.ns
        checks = []
        with db.connect(cfg.pg_dsn, dbname=new_db) as nd, \
                psycopg.connect(cfg.sync_target_url, connect_timeout=20) as neon:
            neon.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            tables, rows, bad = compare_data(ns, nd, neon)
            if bad:
                raise FailbackError("data mismatch Neon vs new copy: %s" % bad[:20])
            checks.append("data:%d tables/%d rows" % (tables, rows))
            if sequences(nd, schemas) != sequences(neon, schemas):
                raise FailbackError("sequence values differ from Neon")
            checks.append("sequences")
            excl = list(getattr(ns, "STANDBY_ONLY", ()))
            sc = _schema_compat(cfg)
            vd = sc.compare(sc.snapshot(nd, ns, with_versions=True), sc.snapshot(neon, ns, with_versions=True), "Neon")
            if not vd["ok"]:
                raise FailbackError("schema of the new copy differs from Neon: %s" % "; ".join(vd["reasons"])[:300])
            checks.append("schema")
            cn, cv = constraints(nd, schemas, excl), constraints(neon, schemas, excl)
            if cn[1] != 0 or cn[0] != cv[0]:
                raise FailbackError("constraints: new %s vs Neon %s" % (cn, cv))
            checks.append("constraints:%d validated" % cn[0])
            neon.rollback()
        with db.connect(cfg.pg_dsn, dbname=new_db) as nd, db.connect(cfg.pg_dsn, dbname=live) as ld:
            a, b = acl_fingerprint(nd, schemas), acl_fingerprint(ld, schemas)
            diff = sorted(k for k in set(a) | set(b) if a.get(k) != b.get(k))
            if diff:
                raise FailbackError("ownership/grants differ from the live database: %s" % diff[:20])
            checks.append("acl:%d objects" % len(a))
        return checks

    def _swap(self, live, new_db, old_db):
        cfg = self.cfg
        with db.connect(cfg.pg_dsn, dbname="postgres") as adm:
            for d in (live, new_db):
                adm.execute(sql.SQL("ALTER DATABASE {} ALLOW_CONNECTIONS false").format(sql.Identifier(d)))
            last = None
            for _ in range(10):
                adm.execute("SELECT pg_terminate_backend(pid, 3000) FROM pg_stat_activity WHERE datname = ANY(%s) "
                            "AND pid <> pg_backend_pid()", ([live, new_db],))
                try:
                    with adm.transaction():
                        adm.execute(sql.SQL("ALTER DATABASE {} RENAME TO {}").format(sql.Identifier(live), sql.Identifier(old_db)))
                        adm.execute(sql.SQL("ALTER DATABASE {} RENAME TO {}").format(sql.Identifier(new_db), sql.Identifier(live)))
                    break
                except psycopg.errors.ObjectInUse as e:
                    last = e
                    time.sleep(0.5)
            else:
                for d in (live, new_db):
                    adm.execute(sql.SQL("ALTER DATABASE {} ALLOW_CONNECTIONS true").format(sql.Identifier(d)))
                raise FailbackError("could not rename databases: %s" % last)
            adm.execute(sql.SQL("ALTER DATABASE {} ALLOW_CONNECTIONS true").format(sql.Identifier(live)))
