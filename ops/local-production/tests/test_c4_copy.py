"""c4_copy.py against two disposable PostgreSQL clusters in a scratch directory.

source cluster: loaded from the real pre-fence Neon dump (decrypted through a pipe, plaintext never written), standing
                in for Neon. Target cluster: stands in for the Mac cluster (no sudo, scratch socket). Neither the real
                Neon, the Mac cluster on 5433 nor any Dev service is touched. Skipped when the dump, gpg access or
                PostgreSQL 18 is unavailable.
Run: python3 -m unittest ops/local-production/tests/test_c4_copy.py   (needs services/identity-api/.venv for psycopg)
"""
import glob
import io
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
SCRIPT = os.path.join(ROOT, "ops", "local-production", "cutover", "c4_copy.py")
PY = os.path.join(ROOT, "services", "identity-api", ".venv", "bin", "python")
PGBIN = os.environ.get("PGBIN", "/opt/homebrew/opt/postgresql@18/bin")
DUMP = (glob.glob(os.path.expanduser("~/BillieWeather-Backups/production/cutover/neon-pre-fence-*.dump.gpg")) or [""])[0]
RECIPIENT = ""
try:
    for l in open(os.path.expanduser("~/.billieweather-backup/config")):
        if "BILLIE_BACKUP_GPG_RECIPIENT=" in l:
            RECIPIENT = l.split("=", 1)[1].strip().strip("'\"")
except OSError:
    pass
RESERVED = {5433, 5434, 3000, 8100, 3100, 8200, 5440}
sys.path.insert(0, os.path.dirname(SCRIPT))


def free_port():
    while True:
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        p = s.getsockname()[1]
        s.close()
        if p not in RESERVED:
            return p


def pg(tool, *a, **kw):
    return subprocess.run([os.path.join(PGBIN, tool)] + list(a), capture_output=True, text=True, **kw)


class C4(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not RECIPIENT:
            raise unittest.SkipTest("no gpg recipient configured")
        for need in (DUMP, PY, os.path.join(PGBIN, "initdb")):
            if not need or not os.path.exists(need):
                raise unittest.SkipTest("missing prerequisite: %r" % need)
        cls.dir = tempfile.mkdtemp(prefix="c4t", dir="/tmp")
        os.chmod(cls.dir, 0o700)
        cls.clusters = {}
        try:
            for name in ("src", "tgt"):
                d, sock, port = os.path.join(cls.dir, name), os.path.join(cls.dir, name + "s"), free_port()
                os.mkdir(sock)
                r = pg("initdb", "-D", d, "-U", "postgres", "--auth=trust", "-E", "UTF8")
                assert r.returncode == 0, r.stderr
                r = pg("pg_ctl", "-D", d, "-o", "-p %d -k %s -c listen_addresses=''" % (port, sock),
                       "-l", os.path.join(cls.dir, name + ".log"), "-w", "start")
                assert r.returncode == 0, r.stdout + r.stderr
                cls.clusters[name] = (d, sock, port)
                roles = ["neondb_owner", "billie_rails_runtime", "billie_identity_runtime", "billie_migrator",
                         "cloud_admin", "neon_superuser"]
                for role in roles:
                    sup = " SUPERUSER" if role in ("neondb_owner", "cloud_admin") and name == "src" else ""
                    assert cls.q(name, "CREATE ROLE %s LOGIN%s" % (role, sup), db="postgres").returncode == 0
            # target: only the roles the Mac cluster has (the neon_* and cloud_admin roles must not be needed)
            for role in ("neondb_owner", "cloud_admin", "neon_superuser"):
                cls.q("tgt", "DROP ROLE %s" % role, db="postgres")
            assert pg("createdb", "-h", cls.sock("src"), "-p", str(cls.port("src")), "-U", "postgres",
                      "-O", "neondb_owner", "-T", "template0", "neondb").returncode == 0
            g = subprocess.Popen(["gpg", "--batch", "--pinentry-mode", "error", "--decrypt", DUMP],
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            r = subprocess.run([os.path.join(PGBIN, "pg_restore"), "-h", cls.sock("src"), "-p", str(cls.port("src")),
                                "-U", "postgres", "-d", "neondb", "--exit-on-error"], stdin=g.stdout,
                               capture_output=True, text=True)
            g.stdout.close()
            if g.wait() or r.returncode:
                raise unittest.SkipTest("cannot decrypt/restore the real dump (gpg locked?): %s" % r.stderr[:200])
            cls.tgt_url = None
        except BaseException:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        for d, _, _ in cls.clusters.values():
            pg("pg_ctl", "-D", d, "-m", "immediate", "-w", "stop")
        shutil.rmtree(cls.dir, ignore_errors=True)

    @classmethod
    def sock(cls, n):
        return cls.clusters[n][1]

    @classmethod
    def port(cls, n):
        return cls.clusters[n][2]

    @classmethod
    def q(cls, n, sql, db):
        return pg("psql", "-h", cls.sock(n), "-p", str(cls.port(n)), "-U", "postgres", "-d", db, "-X", "-qAt",
                  "-v", "ON_ERROR_STOP=1", "-c", sql)

    def setUp(self):
        for db in ("billie_production_cutover", "billie_production_empty", "billie_production"):
            self.q("tgt", 'DROP DATABASE IF EXISTS "%s" WITH (FORCE)' % db, "postgres")
        self.assertEqual(self.q("tgt", "CREATE DATABASE billie_production OWNER billie_migrator TEMPLATE template0", "postgres").returncode, 0)
        self.art = tempfile.mkdtemp(prefix="art", dir=self.dir)
        self.log = os.path.join(self.art, "c4.log")
        self.url = "postgresql://postgres@/neondb?host=%s&port=%d&sslmode=disable" % (self.sock("src"), self.port("src"))
        self.url_secret = self.url          # the URL itself must never appear in the log or output

    def tearDown(self):
        shutil.rmtree(self.art, ignore_errors=True)

    def run_c4(self, *extra, env=True):
        e = dict(os.environ)
        e.pop("NEON_OWNER_URL", None)
        if env:
            e["NEON_OWNER_URL"] = self.url
        cmd = [sys.executable, SCRIPT, "--target-prefix=", "--sock-dir", self.sock("tgt"), "--port", str(self.port("tgt")),
               "--target-user", "postgres", "--art-dir", self.art, "--recipient", RECIPIENT, "--log", self.log,
               "--pgbin", PGBIN, "--python", PY, "--verify-user", "postgres"] + list(extra)
        return subprocess.run(cmd, capture_output=True, text=True, env=e)

    def logtext(self):
        if not os.path.exists(self.log):
            return ""
        with open(self.log) as f:
            return f.read()

    def dbs(self):
        return set(self.q("tgt", "SELECT datname FROM pg_database", "postgres").stdout.split())

    def table_count(self, db):
        return int(self.q("tgt", "SELECT count(*) FROM pg_tables WHERE schemaname IN ('public','identity','billie_release')", db).stdout)

    # ---------------------------------------------------------------- cases
    def test_dry_run_connects_nowhere(self):
        r = subprocess.run([sys.executable, SCRIPT, "--sock-dir", "/nonexistent", "--swap"], capture_output=True, text=True,
                           env={k: v for k, v in os.environ.items() if k != "NEON_OWNER_URL"})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("DRY RUN", r.stderr)
        self.assertIn("SWAP", r.stderr)
        self.assertEqual(self.dbs() & {"billie_production_cutover"}, set())

    def test_missing_source_url(self):
        r = self.run_c4("--execute", env=False)
        self.assertEqual(r.returncode, 2, r.stderr)
        self.assertNotIn("billie_production_cutover", self.dbs())

    def test_success_without_swap_then_swap_then_rollback(self):
        r = self.run_c4("--execute")
        self.assertEqual(r.returncode, 0, r.stderr)
        log = self.logtext()
        for name in ("table digests", "neon_sync verify", "schema fingerprint", "sequences", "foreign keys",
                     "grant counts", "billie_release.target"):
            self.assertRegex(log, r"CHECK %s\s+ok" % name)
        self.assertIn("tables=171", log)
        self.assertIn("owned=154", log)
        self.assertIn("fks=249", log)
        self.assertNotIn("FAIL", log)
        self.assertIn("not swapped", log)
        self.assertEqual(self.table_count("billie_production"), 0)             # untouched without --swap
        self.assertEqual(self.table_count("billie_production_cutover"), 171)
        # the source URL never appears in the log or output
        self.assertNotIn(self.url_secret, log + r.stderr + r.stdout)
        arts = os.listdir(self.art)
        self.assertTrue(any(a.startswith("neon-final-") and a.endswith(".dump.gpg") for a in arts))
        gp = [a for a in arts if a.endswith(".dump.gpg")][0]
        g = subprocess.Popen(["gpg", "--batch", "--pinentry-mode", "error", "--decrypt", os.path.join(self.art, gp)],
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        lst = subprocess.run([os.path.join(PGBIN, "pg_restore"), "-l"], stdin=g.stdout, capture_output=True, text=True)
        g.stdout.close(); g.wait()
        self.assertEqual(lst.returncode, 0)
        self.assertIn("TABLE DATA", lst.stdout)
        # ownership and database privileges
        self.assertEqual(self.q("tgt", "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='billie_production_cutover'", "postgres").stdout.strip(), "billie_migrator")
        self.assertEqual(self.q("tgt", "SELECT has_database_privilege('billie_rails_runtime','billie_production_cutover','CONNECT')", "postgres").stdout.strip(), "t")
        # second run without rollback refuses to overwrite
        self.assertEqual(self.run_c4("--execute").returncode, 2)
        # swap from the verified copy
        r = self.run_c4("--execute", "--verify-only", "--swap")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.table_count("billie_production"), 171)
        self.assertEqual(self.table_count("billie_production_empty"), 0)
        self.assertNotIn("billie_production_cutover", self.dbs())
        # rollback reverses the swap
        r = self.run_c4("--execute", "--rollback")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.table_count("billie_production"), 0)
        self.assertEqual(self.table_count("billie_production_cutover"), 171)
        self.assertNotIn("billie_production_empty", self.dbs())
        # rollback of the unswapped copy drops it
        r = self.run_c4("--execute", "--rollback")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertNotIn("billie_production_cutover", self.dbs())

    def test_full_run_with_swap_flag(self):
        r = self.run_c4("--execute", "--swap")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.table_count("billie_production"), 171)
        self.assertEqual(self.table_count("billie_production_empty"), 0)

    def _failed_verify(self, corrupt_sql, check):
        self.assertEqual(self.run_c4("--execute").returncode, 0)
        self.assertEqual(self.q("tgt", corrupt_sql, "billie_production_cutover").returncode, 0)
        r = self.run_c4("--execute", "--verify-only", "--swap")
        self.assertEqual(r.returncode, 4, r.stderr)
        log = self.logtext()
        self.assertRegex(log, r"CHECK %s\s+FAIL" % check)
        self.assertIn("VERIFICATION FAILED", log)
        self.assertNotIn("SWAP", log.split("VERIFICATION FAILED")[-1])
        self.assertEqual(self.table_count("billie_production"), 0)           # no swap happened
        self.assertIn("billie_production_cutover", self.dbs())
        self.assertNotIn("billie_production_empty", self.dbs())

    def test_corrupted_row_blocks_swap(self):
        self._failed_verify("UPDATE public.billie_cache_entries SET counter = coalesce(counter, 0) + 1 "
                            "WHERE key = (SELECT min(key) FROM public.billie_cache_entries)", "table digests")
        self.assertRegex(self.logtext(), r"CHECK neon_sync verify\s+FAIL")

    def test_wrong_marker_blocks_swap(self):
        self._failed_verify("ALTER TABLE billie_release.target DROP CONSTRAINT target_environment_check; "
                            "UPDATE billie_release.target SET environment = 'development'", "billie_release.target")

    def test_extra_grant_blocks_swap(self):
        self._failed_verify("GRANT SELECT ON ALL TABLES IN SCHEMA identity TO billie_rails_runtime", "grant counts")

    def test_orphan_row_blocks_swap(self):
        # an orphan needs the FK bypassed: possible only as superuser with session_replication_role = replica
        self.assertEqual(self.run_c4("--execute").returncode, 0)
        do = """SET session_replication_role = replica;
DO $$ DECLARE r record; n bigint; BEGIN
  FOR r IN SELECT c.conrelid::regclass AS t, a.attname AS col FROM pg_constraint c
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
           WHERE c.contype = 'f' AND array_length(c.conkey, 1) = 1 AND NOT a.attnotnull AND a.atttypid = 'int8'::regtype
           ORDER BY 1 LOOP
    EXECUTE format('UPDATE %s SET %I = 987654321987 WHERE ctid = (SELECT ctid FROM %s WHERE %I IS NOT NULL LIMIT 1)', r.t, r.col, r.t, r.col);
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n = 1 THEN RETURN; END IF;
  END LOOP;
  RAISE EXCEPTION 'no suitable foreign key row';
END $$;"""
        out = self.q("tgt", do, "billie_production_cutover")
        self.assertEqual(out.returncode, 0, out.stderr)
        r = self.run_c4("--execute", "--verify-only", "--swap")
        self.assertEqual(r.returncode, 4, r.stderr)
        self.assertRegex(self.logtext(), r"CHECK foreign keys\s+FAIL")
        self.assertRegex(self.logtext(), r"orphans=\['")
        self.assertEqual(self.table_count("billie_production"), 0)

    def test_neon_internal_acl_line_aborts_before_apply(self):
        """The REVIEW guard: a cloud_admin/neon_ line left after filtering aborts, nothing is applied, no swap."""
        import c4_copy
        a = c4_copy.parser().parse_args(["--execute", "--target-prefix=", "--sock-dir", self.sock("tgt"),
                                         "--port", str(self.port("tgt")), "--target-user", "postgres",
                                         "--art-dir", self.art, "--pgbin", PGBIN, "--log", self.log])
        os.environ["NEON_OWNER_URL"] = self.url
        try:
            ctx = c4_copy.Ctx(a)
            c4_copy.create_db(ctx)
            leaky = lambda text: c4_copy.filter_acl(text) + "GRANT SELECT ON TABLE public.users TO neon_superuser;\n"
            with self.assertRaises(c4_copy.Fail) as cm:
                c4_copy.apply_acl(ctx, extract=leaky)
        finally:
            os.environ.pop("NEON_OWNER_URL", None)
        self.assertIn("REVIEW", str(cm.exception))
        # nothing was applied: the copy has no grants for the runtime roles
        self.assertEqual(self.q("tgt", "SELECT has_database_privilege('billie_rails_runtime','billie_production_cutover','CONNECT')", "postgres").stdout.strip(), "t")  # PUBLIC default CONNECT, not revoked
        self.assertEqual(self.table_count("billie_production"), 0)

    def test_filter_drops_neon_roles(self):
        import c4_copy
        text = ("GRANT ALL ON TABLE public.t TO cloud_admin;\nGRANT SELECT ON TABLE public.t TO neon_superuser;\n"
                "ALTER TABLE public.t OWNER TO neondb_owner;\nGRANT SELECT ON TABLE public.t TO billie_rails_runtime;\n"
                "CREATE TABLE x ();\n")
        out = c4_copy.filter_acl(text)
        self.assertEqual(out.splitlines(), ["ALTER TABLE public.t OWNER TO billie_migrator;",
                                            "GRANT SELECT ON TABLE public.t TO billie_rails_runtime;"])
        c4_copy.review_guard(out)
        with self.assertRaises(c4_copy.Fail):
            c4_copy.review_guard(out + "REVOKE ALL ON TABLE public.t FROM neon_superuser;\n")

    def test_filter_drops_acl_for_objects_the_dump_excludes(self):
        # Live C4 dry run 2026-12-10: after G7 created billie_release.write_fence on Neon, its GRANTs reached the ACL file
        # while the dump excludes the table, and the ACL transaction failed. The filter must drop them (and billie_standby).
        import c4_copy
        text = ("GRANT SELECT,UPDATE ON TABLE billie_release.write_fence TO billie_rails_runtime;\n"
                "ALTER TABLE billie_release.write_fence OWNER TO neondb_owner;\n"
                "GRANT USAGE ON SCHEMA billie_standby TO billie_rails_runtime;\n"
                "GRANT SELECT ON TABLE billie_release.target TO billie_rails_runtime;\n"
                "GRANT USAGE ON SCHEMA billie_release TO billie_rails_runtime;\n")
        self.assertEqual(c4_copy.filter_acl(text).splitlines(),
                         ["GRANT SELECT ON TABLE billie_release.target TO billie_rails_runtime;",
                          "GRANT USAGE ON SCHEMA billie_release TO billie_rails_runtime;"])
        self.assertIn("billie_release.write_fence", c4_copy.Q_GRANTS)


if __name__ == "__main__":
    unittest.main()
