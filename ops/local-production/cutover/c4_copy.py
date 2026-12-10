#!/usr/bin/env python3
"""CUTOVER.md step C4: copy Neon to the Mac cluster, verify it, optionally swap it in (or roll back).

Default is a DRY RUN: it prints the plan and connects to nothing. Nothing runs without --execute.

  c4_copy.py                                   dry run (plan only)
  c4_copy.py --execute --log LOG               create billie_production_cutover, single pg_dump stream tee'd to a gpg
                                               artifact and pg_restore, ACLs, database privileges, then ALL checks.
                                               Exit 0 only when every check holds. No swap.
  c4_copy.py --execute --swap --log LOG        same, then (only when all checks hold) rename billie_production ->
                                               billie_production_empty and billie_production_cutover -> billie_production.
  c4_copy.py --execute --verify-only [--swap]  re-run the checks (and optionally the swap) on an existing cutover db.
  c4_copy.py --execute --rollback --log LOG    unswapped: drop billie_production_cutover. Swapped: rename back
                                               (billie_production -> billie_production_cutover,
                                               billie_production_empty -> billie_production).

Source: environment variable NEON_OWNER_URL (a postgresql:// URL). It is never printed, never put in argv; the libpq
PG* environment variables are set for the child processes only. Neon is only read (pg_dump, SELECTs).
Target: the Mac cluster over its unix socket. --target-prefix is the command prefix that runs PostgreSQL client tools as
the cluster superuser (default "sudo -n -u _billiepg"); tests pass "" and point --sock-dir at a scratch cluster.

neon_sync verify needs psycopg: run this script with services/identity-api/.venv/bin/python (it has psycopg), or pass
--python "uv run --with psycopg[binary] python". The checks that need no psycopg (per-table digest through psql, same
algorithm as neon_sync verify) always run as well.

Exit codes: 0 ok, 2 usage/precondition, 3 copy failed, 4 verification failed, 5 swap/rollback failed.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import threading
import urllib.parse

SCHEMAS = ("public", "identity", "billie_release")
EXCLUDED_TABLES = (("billie_release", "write_fence"),)
EXPECT_ENV, EXPECT_TARGET = "production", "billieweather-production-sparkling-sun-34139417"
ACL_KEEP = re.compile(r"^(GRANT|REVOKE|ALTER DEFAULT PRIVILEGES) |^ALTER .* OWNER TO .*;$")
ACL_INTERNAL = re.compile(r"cloud_admin|neon_")
# ACL lines for objects the data dump excludes must not be applied (the object does not exist in the copy). Derived from
# EXCLUDED_TABLES and the excluded schema so the dump and the ACL filter cannot drift apart (found by the live C4 dry run:
# GRANT ... ON billie_release.write_fence failed after G7 created that table on Neon).
ACL_EXCLUDED = re.compile(r"\bbillie_standby\b|" + "|".join(
    r"\b%s\.%s\b" % (re.escape(s), re.escape(t)) for s, t in EXCLUDED_TABLES))
SESSION = ("SET TimeZone='UTC'; SET DateStyle='ISO,MDY'; SET IntervalStyle='postgres'; SET extra_float_digits=1;\n")
HERE = os.path.dirname(os.path.abspath(__file__))
SYNC = os.path.join(HERE, "..", "sync", "neon_sync.py")


class Fail(Exception):
    def __init__(self, msg, code=3):
        super().__init__(msg)
        self.code = code


class Ctx:
    def __init__(self, a):
        self.a = a
        self.logf = open(a.log, "a", buffering=1) if a.log else None
        self.pgbin = a.pgbin
        self.prefix = shlex.split(a.target_prefix)
        self.sock = a.sock_dir
        self.port = str(a.port)
        self.cutover, self.live, self.empty = a.cutover_db, a.live_db, a.empty_db
        self.ts = a.ts or dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")

    def log(self, msg):
        line = "%s %s" % (dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), msg)
        print(line, file=sys.stderr, flush=True)
        if self.logf:
            self.logf.write(line + "\n")

    # --- target (Mac cluster, unix socket, cluster superuser through the prefix)
    def tcmd(self, tool, *args, db=None):
        c = self.prefix + [os.path.join(self.pgbin, tool), "-h", self.sock, "-p", self.port]
        if self.a.target_user:
            c += ["-U", self.a.target_user]
        return c + list(args) + (["-d", db] if db else [])

    def tpsql(self, sql, db="postgres", *extra, check=True):
        r = subprocess.run(self.tcmd("psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", *extra, db=db),
                           input=sql, capture_output=True, text=True)
        if check and r.returncode:
            raise Fail("target psql failed (%s): %s" % (db, r.stderr.strip()[:500]))
        return r

    # --- source (Neon, only through the environment)
    def src_env(self):
        url = os.environ.get("NEON_OWNER_URL")
        if not url:
            raise Fail("NEON_OWNER_URL is not set", 2)
        u = urllib.parse.urlparse(url)
        env = dict(os.environ)
        for k in [k for k in env if k.startswith("PG")]:
            del env[k]
        env.update(PGHOST=u.hostname or "", PGDATABASE=(u.path or "/").lstrip("/") or "postgres")
        if u.port:
            env["PGPORT"] = str(u.port)
        if u.username:
            env["PGUSER"] = urllib.parse.unquote(u.username)
        if u.password:
            env["PGPASSWORD"] = urllib.parse.unquote(u.password)
        q = dict(urllib.parse.parse_qsl(u.query))
        if q.get("host"):
            env["PGHOST"] = q["host"]
        if q.get("port"):
            env["PGPORT"] = q["port"]
        env["PGSSLMODE"] = q.get("sslmode", "require")
        if "channel_binding" in q:
            env["PGCHANNELBINDING"] = q["channel_binding"]
        if "options" in q:
            env["PGOPTIONS"] = q["options"]
        return env

    def spsql(self, sql):
        r = subprocess.run([os.path.join(self.pgbin, "psql"), "-X", "-qAt", "-v", "ON_ERROR_STOP=1"],
                           input=sql, capture_output=True, text=True, env=self.src_env())
        if r.returncode:
            raise Fail("source psql failed: %s" % r.stderr.strip()[:500])
        return r.stdout


def step(ctx, name):
    ctx.log("STEP %s" % name)


# ------------------------------------------------------------------------------------------------ plan
def plan(ctx):
    a = ctx.a
    steps = []
    if a.rollback:
        steps = ["ROLLBACK: if %s exists and %s does not: DROP DATABASE %s (unswapped); if %s exists and %s does not: "
                 "rename %s -> %s, %s -> %s (swapped)" % (ctx.cutover, ctx.empty, ctx.cutover, ctx.empty, ctx.cutover,
                                                          ctx.live, ctx.cutover, ctx.empty, ctx.live)]
    else:
        if not a.verify_only:
            steps += ["create database %s (owner billie_migrator, UTF8, template0, locale copied from the source database) via: %s" %
                      (ctx.cutover, " ".join(ctx.prefix) or "(direct)"),
                      "pg_dump $NEON_OWNER_URL -Fc --no-owner --no-privileges --exclude-schema=billie_standby "
                      "--exclude-table=billie_release.write_fence --no-publications --no-subscriptions",
                      "  | tee -> gpg --encrypt --recipient <recipient> -> %s/neon-final-%s.dump.gpg" % (a.art_dir, ctx.ts),
                      "  | tee -> pg_restore --no-owner --no-privileges --exit-on-error --role=billie_migrator -d %s" % ctx.cutover,
                      "pg_dump -s (%s) | keep GRANT/REVOKE/ALTER DEFAULT PRIVILEGES/ALTER..OWNER, drop cloud_admin|neon_, "
                      "neondb_owner -> billie_migrator -> %s/acl-%s.sql" % (",".join(SCHEMAS), a.art_dir, ctx.ts),
                      "REVIEW guard: any cloud_admin|neon_ left in the ACL file aborts before it is applied",
                      "apply ACL file in one transaction; REVOKE ALL ON DATABASE FROM PUBLIC; GRANT CONNECT to "
                      "billie_migrator, billie_rails_runtime, billie_identity_runtime"]
        steps += ["VERIFY (all must hold): per-table row count+md5 equal to Neon (psql digest), neon_sync verify "
                  "0 mismatches, schema fingerprint equal, sequences last_value >= max, FKs validated + 0 orphans, "
                  "per-grantee table privilege counts equal, billie_release.target = %s / %s" % (EXPECT_ENV, EXPECT_TARGET)]
        steps += (["SWAP (only if every check held): %s -> %s, %s -> %s" % (ctx.live, ctx.empty, ctx.cutover, ctx.live)]
                  if a.swap else ["no swap (pass --swap to rename after a successful verification)"])
    ctx.log("DRY RUN: nothing is connected or changed. Plan (target socket %s port %s):" % (ctx.sock, ctx.port))
    for s in steps:
        ctx.log("  - " + s)
    ctx.log("Re-run with --execute to perform it.")


# ------------------------------------------------------------------------------------------------ copy
def recipient(a):
    if a.recipient:
        return a.recipient
    p = os.path.expanduser("~/.billieweather-backup/config")
    try:
        for line in open(p):
            m = re.match(r"\s*(?:export\s+)?BILLIE_BACKUP_GPG_RECIPIENT=(.*)", line)
            if m:
                return m.group(1).strip().strip("'\"")
    except OSError:
        pass
    raise Fail("no gpg recipient (--recipient or BILLIE_BACKUP_GPG_RECIPIENT in %s)" % p, 2)


def db_exists(ctx, name):
    return ctx.tpsql("SELECT 1 FROM pg_database WHERE datname = '%s'" % name).stdout.strip() == "1"


def create_db(ctx):
    step(ctx, "create database %s" % ctx.cutover)
    if db_exists(ctx, ctx.cutover):
        raise Fail("%s already exists; use --rollback first (or --verify-only)" % ctx.cutover, 2)
    # Same collation as the source: text primary keys must sort identically for the content digests (and indexes).
    row = ctx.spsql("SELECT datcollate || '|' || datctype || '|' || datlocprovider::text || '|' || coalesce(datlocale, '') "
                    "FROM pg_database WHERE datname = current_database()").strip().split("|")
    coll, ctype, prov, loc = (row + ["", "", "", ""])[:4]
    ctx.log("source database locale: collate=%s ctype=%s provider=%s locale=%s" % (coll, ctype, prov, loc or "-"))
    if ctx.a.db_locale:
        lopts = ["--locale=" + ctx.a.db_locale]
    elif prov == "b":
        lopts = ["--locale-provider=builtin", "--builtin-locale=" + (loc or "C.UTF-8"), "--locale=" + coll]
    elif prov == "i":
        lopts = ["--locale-provider=icu", "--icu-locale=" + (loc or "und"), "--lc-collate=" + coll, "--lc-ctype=" + ctype]
    else:
        lopts = ["--lc-collate=" + coll, "--lc-ctype=" + ctype]
    r = subprocess.run(ctx.tcmd("createdb", "-O", "billie_migrator", "-E", "UTF8", "-T", "template0", *lopts,
                                ctx.cutover), capture_output=True, text=True)
    if r.returncode:
        raise Fail("createdb failed: " + r.stderr.strip()[:500])


def stream_copy(ctx, rcpt):
    step(ctx, "single pg_dump stream -> gpg artifact + pg_restore")
    art = os.path.join(ctx.a.art_dir, "neon-final-%s.dump.gpg" % ctx.ts)
    os.makedirs(ctx.a.art_dir, exist_ok=True)
    dump = subprocess.Popen([os.path.join(ctx.pgbin, "pg_dump"), "-Fc", "--no-owner", "--no-privileges",
                             "--exclude-schema=billie_standby", "--exclude-table=billie_release.write_fence",
                             "--no-publications", "--no-subscriptions"],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=ctx.src_env())
    gpg = subprocess.Popen(["gpg", "--batch", "--yes", "--encrypt", "--recipient", rcpt, "-o", art],
                           stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    rest = subprocess.Popen(ctx.tcmd("pg_restore", "--no-owner", "--no-privileges", "--exit-on-error",
                                     "--role=billie_migrator", db=ctx.cutover),
                            stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    errs = {}
    for name, p in (("pg_dump", dump), ("gpg", gpg), ("pg_restore", rest)):
        errs[name] = []
        threading.Thread(target=lambda n=name, q=p: errs[n].append(q.stderr.read()), daemon=True).start()
    sinks, total = {"gpg": gpg.stdin, "pg_restore": rest.stdin}, 0
    h = hashlib.sha256()
    while True:
        chunk = dump.stdout.read(1 << 16)
        if not chunk:
            break
        total += len(chunk)
        h.update(chunk)
        for n, s in list(sinks.items()):
            try:
                s.write(chunk)
            except (BrokenPipeError, OSError):
                sinks.pop(n)
    for s in (gpg.stdin, rest.stdin):
        try:
            s.close()
        except OSError:
            pass
    codes = {n: p.wait() for n, p in (("pg_dump", dump), ("gpg", gpg), ("pg_restore", rest))}
    for t in threading.enumerate():
        if t is not threading.current_thread() and t.daemon:
            t.join(2)
    ctx.log("dump stream %d bytes sha256 %s; exit codes %s" % (total, h.hexdigest()[:16], codes))
    bad = [n for n, c in codes.items() if c]
    if bad or len(sinks) != 2:
        raise Fail("copy failed in %s: %s" % (",".join(bad) or "stream", " | ".join(
            "%s: %s" % (n, b"".join(errs[n]).decode(errors="replace").strip()[:300]) for n in bad)))
    if not os.path.getsize(art):
        raise Fail("encrypted artifact is empty")
    ctx.log("artifact %s (%d bytes encrypted)" % (art, os.path.getsize(art)))


def filter_acl(text):
    """The C4 filter: keep ACL/owner lines, drop Neon-internal roles, map neondb_owner -> billie_migrator."""
    out = []
    for line in text.splitlines():
        if ACL_KEEP.search(line) and not ACL_INTERNAL.search(line) and not ACL_EXCLUDED.search(line):
            out.append(line.replace("neondb_owner", "billie_migrator"))
    return "\n".join(out) + ("\n" if out else "")


def review_guard(acl):
    bad = [i + 1 for i, l in enumerate(acl.splitlines()) if ACL_INTERNAL.search(l)]
    if bad:
        raise Fail("REVIEW: Neon-internal roles (cloud_admin|neon_) remain in the ACL file at line(s) %s; "
                   "nothing was applied" % bad[:10])


def apply_acl(ctx, extract=None):
    step(ctx, "ACL extraction (source schema-only dump)")
    r = subprocess.run([os.path.join(ctx.pgbin, "pg_dump"), "-s"] + ["--schema=" + s for s in SCHEMAS],
                       capture_output=True, text=True, env=ctx.src_env())
    if r.returncode:
        raise Fail("pg_dump -s failed: " + r.stderr.strip()[:300])
    acl = (extract or filter_acl)(r.stdout)
    path = os.path.join(ctx.a.art_dir, "acl-%s.sql" % ctx.ts)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(acl)
    ctx.log("ACL file %s: %d statements" % (path, len(acl.splitlines())))
    review_guard(acl)
    if not acl.strip():
        raise Fail("ACL file is empty; refusing to continue without grants")
    step(ctx, "apply ACL (single transaction) and database privileges")
    ctx.tpsql(acl, ctx.cutover, "-1")
    ctx.tpsql('REVOKE ALL ON DATABASE "%s" FROM PUBLIC;\n'
              'GRANT CONNECT ON DATABASE "%s" TO billie_migrator, billie_rails_runtime, billie_identity_runtime;\n'
              % (ctx.cutover, ctx.cutover), ctx.cutover)


# ------------------------------------------------------------------------------------------------ verification
def sql_list(items):
    return ",".join("'%s'" % i for i in items)


Q_TABLES = ("SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
            "WHERE c.relkind IN ('r','p') AND n.nspname IN (%s) AND (n.nspname || '.' || c.relname) NOT IN (%s) "
            "ORDER BY 1" % (sql_list(SCHEMAS), sql_list("%s.%s" % t for t in EXCLUDED_TABLES)))
Q_FPRINT = ("SELECT n.nspname || '.' || c.relname || '.' || a.attname || ':' || format_type(a.atttypid, a.atttypmod) "
            "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
            "JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped "
            "WHERE c.relkind IN ('r','p') AND n.nspname IN (%s) AND (n.nspname || '.' || c.relname) NOT IN (%s) "
            "ORDER BY 1" % (sql_list(SCHEMAS), sql_list("%s.%s" % t for t in EXCLUDED_TABLES)))
Q_DIGEST_GEN = ("SELECT format('SELECT %%L, count(*), md5(COALESCE(string_agg(md5(t::text), '''' ORDER BY %%s), '''')) "
                "FROM %%I.%%I t;', n.nspname || '.' || c.relname, "
                "(SELECT string_agg(quote_ident(a.attname), ',' ORDER BY k.ord) FROM pg_index i "
                " CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum, ord) "
                " JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum "
                " WHERE i.indrelid = c.oid AND i.indisprimary), n.nspname, c.relname) "
                "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
                "WHERE c.relkind IN ('r','p') AND n.nspname IN (%s) AND (n.nspname || '.' || c.relname) NOT IN (%s) "
                "ORDER BY n.nspname, c.relname" % (sql_list(SCHEMAS), sql_list("%s.%s" % t for t in EXCLUDED_TABLES)))
Q_GRANTS = ("SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END, count(*) "
            "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
            "CROSS JOIN LATERAL aclexplode(c.relacl) x WHERE c.relkind IN ('r','p') AND n.nspname IN (%s) "
            "AND n.nspname || '.' || c.relname NOT IN (%s) "
            "GROUP BY 1 ORDER BY 1" % (sql_list(SCHEMAS), sql_list("%s.%s" % t for t in EXCLUDED_TABLES)))
Q_SEQ_GEN = ("SELECT format('SELECT %%L, %%L::bigint, (SELECT max(%%I) FROM %%I.%%I);', s.nspname || '.' || sq.relname, "
             "(SELECT last_value FROM pg_sequences ps WHERE ps.schemaname = s.nspname AND ps.sequencename = sq.relname), "
             "a.attname, tn.nspname, t.relname) "
             "FROM pg_depend d JOIN pg_class sq ON sq.oid = d.objid AND sq.relkind = 'S' "
             "JOIN pg_namespace s ON s.oid = sq.relnamespace JOIN pg_class t ON t.oid = d.refobjid "
             "JOIN pg_namespace tn ON tn.oid = t.relnamespace "
             "JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid "
             "WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a','i') "
             "AND tn.nspname IN (%s) ORDER BY 1" % sql_list(SCHEMAS))
Q_FK_GEN = ("SELECT format('SELECT %%L, count(*) FROM %%s c WHERE %%s AND NOT EXISTS (SELECT 1 FROM %%s p WHERE %%s);', "
            "con.conname, con.conrelid::regclass, "
            "(SELECT string_agg(format('c.%%I IS NOT NULL', a.attname), ' AND ') FROM unnest(con.conkey) k(n) "
            " JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n), con.confrelid::regclass, "
            "(SELECT string_agg(format('p.%%I = c.%%I', pa.attname, ca.attname), ' AND ' ORDER BY k.ord) "
            " FROM unnest(con.conkey, con.confkey) WITH ORDINALITY k(cn, pn, ord) "
            " JOIN pg_attribute ca ON ca.attrelid = con.conrelid AND ca.attnum = k.cn "
            " JOIN pg_attribute pa ON pa.attrelid = con.confrelid AND pa.attnum = k.pn)) "
            "FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace "
            "WHERE con.contype = 'f' AND n.nspname IN (%s) ORDER BY 1" % sql_list(SCHEMAS))


def map_owner(text):
    return text.replace("neondb_owner", "billie_migrator")


def run_checks(ctx):
    """Run every check without short-circuiting; return the list of failed check names."""
    step(ctx, "verification")
    failed = []

    def result(name, ok, detail=""):
        ctx.log("CHECK %-22s %s %s" % (name, "ok" if ok else "FAIL", detail))
        if not ok:
            failed.append(name)

    def safe(name, fn):
        try:
            fn()
        except Fail as e:
            result(name, False, "(%s)" % e)

    def tq(sql):
        return ctx.tpsql(SESSION + sql, ctx.cutover).stdout

    def sq(sql):
        return ctx.spsql(SESSION + sql)

    def digest():
        gen_s = sq(Q_DIGEST_GEN)
        gen_t = tq(Q_DIGEST_GEN)
        rows_s = sorted(l for l in sq(gen_s).splitlines() if l)
        rows_t = sorted(l for l in tq(gen_t).splitlines() if l)
        bad = sorted({l.split("|")[0] for l in set(rows_s) ^ set(rows_t)})
        total = sum(int(l.split("|")[1]) for l in rows_t)
        result("table digests", not bad and rows_s and len(rows_s) == len(rows_t),
               "tables=%d rows=%d mismatched=%s" % (len(rows_t), total, bad[:10]))
    safe("table digests", digest)

    def neon_sync():
        if ctx.a.skip_neon_sync:
            ctx.log("WARNING neon_sync verify skipped by --skip-neon-sync-verify; the psql digest above is the same algorithm")
            return
        env = dict(os.environ)
        env["BILLIE_SYNC_SOURCE_URL"] = "postgresql://%s@/%s?host=%s&port=%s" % (
            ctx.a.verify_user, ctx.cutover, urllib.parse.quote(ctx.sock, safe=""), ctx.port)
        env["BILLIE_SYNC_TARGET_URL"] = os.environ.get("NEON_OWNER_URL", "")
        r = subprocess.run(shlex.split(ctx.a.python) + [os.path.abspath(ctx.a.sync_script), "verify"],
                           capture_output=True, text=True, env=env)
        try:
            j = json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            j = {}
        result("neon_sync verify", r.returncode == 0 and j.get("ok") is True and not j.get("mismatched"),
               "exit=%s tables=%s rows=%s mismatched=%s%s" % (
                   r.returncode, j.get("tables"), j.get("rows"), j.get("mismatched"),
                   "" if j else " stderr=" + re.sub(r"postgres(ql)?://\S+", "<url>", r.stderr.strip()[-200:])))
    safe("neon_sync verify", neon_sync)

    def fprint():
        a = hashlib.sha256(map_owner(sq(Q_FPRINT)).encode()).hexdigest()
        b = hashlib.sha256(tq(Q_FPRINT).encode()).hexdigest()
        result("schema fingerprint", a == b, a[:16] + (" == " if a == b else " != ") + b[:16])
    safe("schema fingerprint", fprint)

    def seqs():
        gen = tq(Q_SEQ_GEN).splitlines()
        rows = [l.split("|") for l in tq("\n".join(gen)).splitlines() if l]
        bad = [r[0] for r in rows if r[2] and (not r[1] or int(r[1]) < int(r[2]))]
        result("sequences", len(gen) > 0 and len(rows) == len(gen) and not bad,
               "owned=%d violations=%s" % (len(gen), bad[:10]))
    safe("sequences", seqs)

    def fks():
        unval = tq("SELECT conname FROM pg_constraint WHERE contype = 'f' AND NOT convalidated").split()
        gen = tq(Q_FK_GEN).splitlines()
        rows = [l.split("|") for l in tq("\n".join(gen)).splitlines() if l]
        orphans = [r[0] for r in rows if int(r[1])]
        result("foreign keys", len(gen) > 0 and len(rows) == len(gen) and not unval and not orphans,
               "fks=%d unvalidated=%s orphans=%s" % (len(gen), unval[:5], orphans[:5]))
    safe("foreign keys", fks)

    def grants():
        def parse(t, mapped):
            skip = lambda g: ACL_INTERNAL.search(g)
            d = {}
            for l in t.splitlines():
                if l:
                    g, n = l.split("|")
                    g = g.replace("neondb_owner", "billie_migrator") if mapped else g
                    if not skip(g):
                        d[g] = d.get(g, 0) + int(n)
            return d
        a, b = parse(sq(Q_GRANTS), True), parse(tq(Q_GRANTS), False)
        result("grant counts", a == b and bool(a), "source=%s target=%s" % (a, b) if a != b else str(b))
    safe("grant counts", grants)

    def marker():
        row = tq("SELECT environment || '|' || target_id FROM billie_release.target").strip()
        want = "%s|%s" % (EXPECT_ENV, EXPECT_TARGET)
        result("billie_release.target", row == want, "found=%r" % (row if row != want else "expected value"))
    safe("billie_release.target", marker)
    return failed


# ------------------------------------------------------------------------------------------------ swap / rollback
def rename_pair(ctx, first, second):
    """Two renames in one psql session; each is (from, to)."""
    ctx.tpsql('ALTER DATABASE "%s" RENAME TO "%s";\nALTER DATABASE "%s" RENAME TO "%s";\n' % (first + second))


def swap(ctx):
    step(ctx, "SWAP %s -> %s, %s -> %s" % (ctx.live, ctx.empty, ctx.cutover, ctx.live))
    if db_exists(ctx, ctx.empty):
        raise Fail("%s already exists; refusing to overwrite" % ctx.empty, 5)
    try:
        rename_pair(ctx, (ctx.live, ctx.empty), (ctx.cutover, ctx.live))
    except Fail as e:
        raise Fail("swap failed (is anything still connected?): %s" % e, 5)
    ctx.log("swap done; %s is the copy, %s the previous empty database" % (ctx.live, ctx.empty))


def rollback(ctx):
    step(ctx, "ROLLBACK")
    cut, emp = db_exists(ctx, ctx.cutover), db_exists(ctx, ctx.empty)
    try:
        if cut and not emp:
            ctx.tpsql('DROP DATABASE "%s";' % ctx.cutover)
            ctx.log("dropped %s (not swapped); Neon is unchanged" % ctx.cutover)
        elif emp and not cut:
            rename_pair(ctx, (ctx.live, ctx.cutover), (ctx.empty, ctx.live))
            ctx.log("swap reversed: %s is the empty database again, the copy is %s" % (ctx.live, ctx.cutover))
        else:
            raise Fail("ambiguous state (cutover exists=%s, empty exists=%s); not touching anything" % (cut, emp), 5)
    except Fail as e:
        raise Fail(str(e), 5)


# ------------------------------------------------------------------------------------------------ main
def run(ctx):
    a = ctx.a
    if a.rollback:
        return rollback(ctx)
    if not a.verify_only:
        rcpt = recipient(a)
        create_db(ctx)
        stream_copy(ctx, rcpt)
        apply_acl(ctx)
    elif not db_exists(ctx, ctx.cutover):
        raise Fail("%s does not exist" % ctx.cutover, 2)
    failed = run_checks(ctx)
    if failed:
        raise Fail("VERIFICATION FAILED: %s. No swap. Roll back with --rollback (R4) and go to R3." % ", ".join(failed), 4)
    ctx.log("VERIFICATION OK: every check holds")
    if a.swap:
        swap(ctx)
    else:
        ctx.log("not swapped (no --swap)")


def parser():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--execute", action="store_true", help="really run (default: dry run, connects nowhere)")
    p.add_argument("--swap", action="store_true", help="rename the verified copy into place")
    p.add_argument("--rollback", action="store_true", help="drop the cutover db, or reverse the swap")
    p.add_argument("--verify-only", action="store_true", help="only run the checks on an existing cutover db")
    p.add_argument("--log", help="log file (appended); default stderr only")
    p.add_argument("--art-dir", default=os.path.expanduser("~/BillieWeather-Backups/production/cutover"))
    p.add_argument("--ts", help="timestamp for artifact names (default now, UTC)")
    p.add_argument("--recipient", help="gpg recipient (default: ~/.billieweather-backup/config)")
    p.add_argument("--pgbin", default=os.environ.get("PGBIN", "/opt/homebrew/opt/postgresql@18/bin"))
    p.add_argument("--target-prefix", default="sudo -n -u _billiepg", help='command prefix for target clients ("" = direct)')
    p.add_argument("--sock-dir", default=os.environ.get("BASE_RUN", "/Library/BillieWeather/run"),
                   help="target cluster socket directory ($BASE/run)")
    p.add_argument("--port", type=int, default=5433)
    p.add_argument("--target-user", help="superuser role for target clients (default: the OS user the prefix runs as)")
    p.add_argument("--db-locale", help="override the locale of the new database (default: the source database's)")
    p.add_argument("--cutover-db", default="billie_production_cutover")
    p.add_argument("--live-db", default="billie_production")
    p.add_argument("--empty-db", default="billie_production_empty")
    p.add_argument("--python", default=os.path.join(HERE, "..", "..", "..", "services", "identity-api", ".venv", "bin", "python"),
                   help="python with psycopg for neon_sync verify")
    p.add_argument("--sync-script", default=SYNC)
    p.add_argument("--verify-user", default="billie_migrator", help="role neon_sync verify connects as on the target socket")
    p.add_argument("--skip-neon-sync-verify", dest="skip_neon_sync", action="store_true",
                   help="skip neon_sync verify (when the invoking user cannot authenticate to the socket); the psql digest still runs")
    return p


def main(argv=None):
    a = parser().parse_args(argv)
    ctx = Ctx(a)
    if not a.execute:
        plan(ctx)
        return 0
    if a.swap and a.rollback:
        ctx.log("--swap and --rollback are mutually exclusive")
        return 2
    ctx.log("c4_copy start: swap=%s rollback=%s verify_only=%s socket=%s port=%s" %
            (a.swap, a.rollback, a.verify_only, ctx.sock, ctx.port))
    try:
        run(ctx)
    except Fail as e:
        ctx.log("ERROR %s" % e)
        return e.code
    ctx.log("c4_copy finished ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
