"""End-to-end tests of the local Production tooling against a scratch base (no root, no Production access).

    python3 -m unittest discover -s ops/local-production/tests -v        (about 1-2 minutes)

Creates: a real PostgreSQL 18 cluster on a free port in a temp directory, a throwaway GPG key in a temp GNUPGHOME.
Removes everything in tearDownClass.  Tests are numbered because they build on each other.
"""
import datetime
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

LP = Path(__file__).resolve().parents[1]
REPO = LP.parents[1]
sys.path.insert(0, str(LP / "lib"))
from billie_prod import sizing  # noqa: E402

PGBIN = next((p for p in ("/opt/homebrew/opt/postgresql@18/bin", "/usr/local/opt/postgresql@18/bin") if Path(p, "initdb").exists()), "")


def free_port():
    import socket
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


@unittest.skipUnless(PGBIN and shutil.which("gpg"), "needs PostgreSQL 18 (Homebrew) and gpg")
class LocalProduction(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = Path(tempfile.mkdtemp(prefix="bp"))
        cls.gnupg = tempfile.mkdtemp(prefix="bwg", dir="/tmp")
        cls.port = str(free_port())
        cls.env = dict(os.environ, BILLIE_PROD_BASE=str(cls.base), BILLIE_PROD_PG_PORT=cls.port, BILLIE_PG_BIN=PGBIN,
                       GNUPGHOME=cls.gnupg, BILLIE_BACKUP_CONFIG="/nonexistent", LC_ALL="en_US.UTF-8")
        os.chmod(cls.gnupg, 0o700)
        r = subprocess.run(["gpg", "--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--quick-generate-key",
                            "test-backup@example.invalid", "default", "default", "never"], env=cls.env, capture_output=True, text=True)
        assert r.returncode == 0, r.stderr
        out = subprocess.run(["gpg", "--batch", "--with-colons", "--fingerprint", "test-backup@example.invalid"], env=cls.env,
                             capture_output=True, text=True).stdout
        cls.fpr = [l.split(":")[9] for l in out.splitlines() if l.startswith("fpr:")][0]
        cls.env["BILLIE_BACKUP_GPG_RECIPIENT"] = cls.fpr
        cls.cluster = [str(LP / "database" / "cluster.sh")]
        r = cls.sh(cls.cluster + ["init"])
        assert r.returncode == 0, r.stdout + r.stderr
        r = cls.sh(cls.cluster + ["start"])
        assert r.returncode == 0, r.stdout + r.stderr
        cls.sql("""
          CREATE TABLE public.accounts (id bigserial PRIMARY KEY, name text NOT NULL, balance numeric(14,2) NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
          CREATE TABLE public.transactions (id bigserial PRIMARY KEY, account_id bigint NOT NULL REFERENCES public.accounts(id), amount numeric(14,2) NOT NULL, memo text, blob bytea);
          CREATE INDEX ON public.transactions(account_id);
          CREATE TABLE identity.sessions (id serial PRIMARY KEY, subject text NOT NULL, data jsonb);
          INSERT INTO public.accounts(name, balance) SELECT 'synthetic ' || g, g * 10.25 FROM generate_series(1, 200) g;
          INSERT INTO public.transactions(account_id, amount, memo, blob) SELECT 1 + (g % 200), (g % 97) - 40.5, 'memo ' || g, decode(md5(g::text), 'hex') FROM generate_series(1, 3000) g;
          INSERT INTO identity.sessions(subject, data) SELECT 'subject' || g, jsonb_build_object('n', g) FROM generate_series(1, 50) g;
        """, db="billie_production")

    @classmethod
    def tearDownClass(cls):
        subprocess.run(cls.cluster + ["stop"], env=cls.env, capture_output=True)
        subprocess.run([PGBIN + "/pg_ctl", "stop", "-D", str(cls.base / "pgdata"), "-m", "immediate"], capture_output=True)
        subprocess.run(["gpgconf", "--kill", "all"], env=cls.env, capture_output=True)
        shutil.rmtree(cls.base, ignore_errors=True)
        shutil.rmtree(cls.gnupg, ignore_errors=True)

    @classmethod
    def sh(cls, cmd, env=None, **kw):
        e = dict(cls.env); e.update(env or {})
        return subprocess.run([str(c) for c in cmd], env=e, capture_output=True, text=True, **kw)

    @classmethod
    def sql(cls, sql, db="postgres", env=None):
        e = dict(cls.env); e.update(env or {})
        r = subprocess.run([PGBIN + "/psql", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-h", str(cls.base / "run"), "-p", cls.port, "-d", db, "-c", sql],
                           env=e, capture_output=True, text=True)
        assert r.returncode == 0, r.stderr
        return r.stdout.strip()

    def backup_dir(self):
        return self.base / "backups" / "daily"

    def notifications(self):
        return sorted((self.base / "state" / "notifications").glob("*.json"))

    # ---- cluster ----
    def test_01_cluster_check(self):
        r = self.sh(self.cluster + ["check"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("all passed", r.stdout)

    def test_02_runtime_role_login_via_pgpass(self):
        r = subprocess.run([PGBIN + "/psql", "-X", "-At", "-h", "127.0.0.1", "-p", self.port, "-U", "billie_rails_runtime", "-d", "billie_production",
                            "-c", "select current_user"], env=dict(self.env, PGPASSFILE=str(self.base / "state" / "pgpass")), capture_output=True, text=True)
        self.assertEqual(r.stdout.strip(), "billie_rails_runtime", r.stderr)

    # ---- backup ----
    def test_10_backup_run_encrypts_and_verifies(self):
        r = self.sh([LP / "backup" / "backup.sh"])
        self.assertEqual(r.returncode, 0, r.stderr)
        files = sorted(self.backup_dir().glob("production-*.dump.gpg"))
        self.assertEqual(len(files), 1)
        f = files[0]
        stamp = f.name[len("production-"):-len(".dump.gpg")]
        m = json.loads((self.backup_dir() / ("production-%s.manifest.json" % stamp)).read_text())
        self.assertTrue(m["verified"]["ok"])
        self.assertEqual(m["encrypted_for"], self.fpr)
        self.assertEqual(m["tables"]["public.transactions"]["rows"], 3000)
        self.assertEqual(m["tables"]["identity.sessions"]["rows"], 50)
        shasum = (self.backup_dir() / ("production-%s.sha256" % stamp)).read_text().split()[0]
        self.assertEqual(shasum, m["sha256"])
        self.assertEqual(subprocess.run(["shasum", "-a", "256", str(f)], capture_output=True, text=True).stdout.split()[0], m["sha256"])
        # content is OpenPGP, not a plain pg_dump archive
        self.assertNotEqual(f.read_bytes()[:5], b"PGDMP")
        dec = subprocess.run(["gpg", "--batch", "--decrypt", str(f)], env=self.env, capture_output=True)
        self.assertEqual(dec.returncode, 0, dec.stderr)
        self.assertEqual(dec.stdout[:5], b"PGDMP")
        self.assertTrue((self.backup_dir() / ("production-%s.globals.sql.gpg" % stamp)).exists())
        self.assertEqual(list(self.backup_dir().glob("*.partial")), [])
        self.assertEqual(list((self.base / "backups" / "scratch").glob("*")), [], "scratch cluster removed")
        st = self.sh([LP / "backup" / "backup.sh", "status"])
        self.assertEqual(st.returncode, 0, st.stdout)

    def test_11_backup_detects_nothing_in_notifications_on_success(self):
        self.assertEqual(self.notifications(), [])

    def test_12_backup_without_key_fails_and_notifies(self):
        r = self.sh([LP / "backup" / "backup.sh"], env={"BILLIE_BACKUP_GPG_RECIPIENT": "", "BILLIE_BACKUP_CONFIG": "/nonexistent"})
        self.assertEqual(r.returncode, 1)
        n = self.notifications()
        self.assertEqual(len(n), 1)
        rec = json.loads(n[0].read_text())
        self.assertEqual(rec["kind"], "backup-failed")
        self.assertIn("refusing an unencrypted backup", rec["message"])
        st = json.loads((self.base / "state" / "backup-status.json").read_text())
        self.assertEqual(st["last_result"], "failed")
        self.assertEqual(len(list(self.backup_dir().glob("production-*.dump.gpg"))), 1)

    def test_13_low_disk_fails_before_dumping(self):
        before = len(self.notifications())
        r = self.sh([LP / "backup" / "backup.sh"], env={"BILLIE_BACKUP_MIN_FREE_MB": "999999999"})
        self.assertEqual(r.returncode, 1)
        self.assertIn("not enough free disk", r.stderr)
        self.assertEqual(len(self.notifications()), before + 1)
        self.assertEqual(len(list(self.backup_dir().glob("production-*.dump.gpg"))), 1)

    def test_14_backup_dry_run_writes_nothing(self):
        r = self.sh([LP / "backup" / "backup.sh", "--dry-run"])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(len(list(self.backup_dir().glob("production-*.dump.gpg"))), 1)

    def test_15_second_backup_after_changes_matches_new_data(self):
        self.sql("INSERT INTO public.accounts(name, balance) VALUES ('later', 1.00)", db="billie_production")
        time.sleep(1.1)  # distinct timestamp
        r = self.sh([LP / "backup" / "backup.sh"])
        self.assertEqual(r.returncode, 0, r.stderr)
        newest = sorted(self.backup_dir().glob("production-*.manifest.json"))[-1]
        self.assertEqual(json.loads(newest.read_text())["tables"]["public.accounts"]["rows"], 201)

    # ---- restore ----
    def newest_backup(self):
        return sorted(self.backup_dir().glob("production-*.dump.gpg"))[-1]

    def test_20_restore_rehearsal(self):
        r = self.sh([LP / "backup" / "restore.sh", self.newest_backup(), "--rehearse"])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("match the manifest", r.stderr)

    def test_21_restore_into_new_database(self):
        r = self.sh([LP / "backup" / "restore.sh", self.newest_backup(), "--into-db", "billie_restore_test"])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.sql("SELECT count(*) FROM public.transactions", db="billie_restore_test"), "3000")
        self.assertEqual(self.sql("SELECT count(*) FROM public.accounts", db="billie_restore_test"), "201")
        self.assertEqual(self.sql("SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='billie_restore_test'"), "billie_migrator")

    def test_22_restore_refuses_live_and_existing_database(self):
        f = self.newest_backup()
        self.assertNotEqual(self.sh([LP / "backup" / "restore.sh", f, "--into-db", "billie_production"]).returncode, 0)
        self.assertNotEqual(self.sh([LP / "backup" / "restore.sh", f, "--into-db", "billie_restore_test"]).returncode, 0)

    def test_23_restore_detects_tampering(self):
        f = self.newest_backup()
        bad = f.with_name("production-20200101T000000Z.dump.gpg")
        shutil.copy(str(f), str(bad))
        shutil.copy(str(f.with_name(f.name.replace(".dump.gpg", ".manifest.json"))), str(bad.with_name("production-20200101T000000Z.manifest.json")))
        with open(str(bad), "ab") as fh:
            fh.write(b"x")
        r = self.sh([LP / "backup" / "restore.sh", bad, "--rehearse"])
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("sha256 mismatch", r.stderr)
        bad.unlink(); bad.with_name("production-20200101T000000Z.manifest.json").unlink()

    # ---- retention ----
    def make_set(self, d, days_ago, verified=True):
        ts = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=days_ago)).strftime("%Y%m%dT%H%M%SZ")
        for suffix, body in ((".dump.gpg", "x"), (".sha256", "x"), (".manifest.json", json.dumps({"verified": {"ok": verified}}))):
            (d / ("production-%s%s" % (ts, suffix))).write_text(body)
        return ts

    def test_30_retention_keeps_newest_verified(self):
        d = Path(tempfile.mkdtemp(prefix="ret"))
        try:
            env = {"BILLIE_BACKUP_DIR": str(d)}
            a = self.make_set(d, 60); b = self.make_set(d, 45); c = self.make_set(d, 2, verified=False); e = self.make_set(d, 40, verified=False)
            self.assertEqual(self.sh([LP / "backup" / "backup.sh", "prune"], env=env).returncode, 0)
            left = {p.name.split(".")[0] for p in d.glob("production-*")}
            self.assertEqual(left, {"production-" + b, "production-" + c})   # old but newest verified kept; recent unverified kept
            # a new verified backup supersedes the old one, which may now go
            f = self.make_set(d, 0)
            self.sh([LP / "backup" / "backup.sh", "prune"], env=env)
            left = {p.name.split(".")[0] for p in d.glob("production-*")}
            self.assertEqual(left, {"production-" + c, "production-" + f})
            # --dry-run deletes nothing
            g = self.make_set(d, 90)
            self.sh([LP / "backup" / "backup.sh", "prune", "--dry-run"], env=env)
            self.assertTrue((d / ("production-%s.dump.gpg" % g)).exists())
        finally:
            shutil.rmtree(str(d), ignore_errors=True)

    # ---- CLI ----
    def cli(self, *args, **kw):
        return self.sh([LP / "bin" / "billie-production"] + list(args), **kw)

    def test_40_cli_doctor_json(self):
        r = self.cli("doctor", "--json")
        self.assertIn(r.returncode, (0,), r.stdout + r.stderr)
        d = json.loads(r.stdout)
        names = {c["name"]: c["status"] for c in d["checks"]}
        for n in ("architecture", "ram", "postgresql18", "ruby", "python3.13", "cloudflared", "filevault", "privileged-setup", "backup-key"):
            self.assertIn(n, names)
        self.assertEqual(names["postgresql18"], "ok")
        self.assertEqual(d["base"], str(self.base))

    def test_41_cli_stubs_exit_3(self):
        for c in ("sync", "failover", "failback", "export", "import", "upgrade", "install", "configure", "uninstall"):
            r = self.cli(c)
            self.assertEqual(r.returncode, 3, c)
            self.assertIn("not yet implemented", r.stderr)

    def test_42_deploy_dry_run_changes_nothing(self):
        r = self.cli("deploy", "--dry-run", "--archive-path", "ops/local-production")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("dry-run", r.stdout)
        self.assertFalse((self.base / "releases").exists())
        self.assertFalse((self.base / "current").exists())

    def test_43_deploy_switch_rollback(self):
        shas = subprocess.run(["git", "-C", str(REPO), "rev-list", "-n", "2", "HEAD", "--", "ops/local-production"], capture_output=True, text=True).stdout.split()
        if len(shas) < 2:
            self.skipTest("needs two commits touching ops/local-production")
        new, old = shas
        for sha in (old, new):
            r = self.cli("deploy", "--sha", sha, "--skip-deps", "--archive-path", "ops/local-production")
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        cur = self.base / "current"
        self.assertTrue(cur.is_symlink())
        self.assertEqual(cur.resolve().name, new)
        self.assertTrue((cur / "RELEASE").exists())
        self.assertTrue((cur / "ops" / "local-production" / "bin" / "run-service").exists())
        st = json.loads((self.base / "state" / "deploy.json").read_text())
        self.assertEqual((st["current"], st["previous"]), (new, old))
        r = self.cli("rollback")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(cur.resolve().name, old)
        st = json.loads((self.base / "state" / "deploy.json").read_text())
        self.assertEqual((st["current"], st["previous"]), (old, new))

    def test_44_status_and_service_lifecycle_direct_mode(self):
        self.sh(self.cluster + ["stop"])
        r = self.cli("status", "--json")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout)["services"]["postgres"]["state"], "stopped")
        r = self.cli("start", "postgres")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        for _ in range(60):
            if self.sh([PGBIN + "/pg_isready", "-q", "-h", str(self.base / "run"), "-p", self.port]).returncode == 0:
                break
            time.sleep(0.5)
        else:
            self.fail("postgres did not come up via run-service")
        self.assertEqual(json.loads(self.cli("status", "postgres", "--json").stdout)["services"]["postgres"]["state"], "running")
        h = self.cli("health", "--json")
        self.assertEqual(json.loads(h.stdout)["checks"]["postgres"], "ok")
        self.assertEqual(h.returncode, 1)   # rails and identity are not running
        # unconfigured services exit 0 without error
        self.assertEqual(self.sh(["bash", LP / "bin" / "run-service", "worker"]).returncode, 0)
        r = self.cli("stop", "postgres")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(json.loads(self.cli("status", "postgres", "--json").stdout)["services"]["postgres"]["state"], "stopped")
        self.assertNotEqual(self.sh([PGBIN + "/pg_isready", "-q", "-h", str(self.base / "run"), "-p", self.port]).returncode, 0)

    def test_45_installed_mode_prints_commands_without_running_sudo(self):
        # default base, setup not done on this Mac: nothing runs, commands are printed
        env = {"BILLIE_PROD_BASE": "/Library/BillieWeather/production"}
        if Path("/Library/LaunchDaemons/com.billieweather.prod.postgres.plist").exists():
            self.skipTest("privileged setup is present on this Mac")
        r = self.cli("start", "postgres", "--dry-run", env=env)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("sudo -n /bin/launchctl bootstrap system /Library/LaunchDaemons/com.billieweather.prod.postgres.plist", r.stdout)
        r = self.cli("status", env=env)
        self.assertIn("privileged setup not done", r.stdout)

    def test_16_cli_backup_dry_run_via_dispatcher(self):
        r = self.cli("backup", "--dry-run")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("dry-run", r.stderr)

    def test_46_verification_compare_detects_differences(self):
        sys.path.insert(0, str(LP / "backup"))
        import bkcommon
        a = {"tables": {"public.t": {"rows": 2, "md5": "aa"}}, "constraints": 1, "indexes": 1, "sequences": 0}
        self.assertEqual(bkcommon.compare(a, json.loads(json.dumps(a))), [])
        b = json.loads(json.dumps(a)); b["tables"]["public.t"]["md5"] = "bb"
        self.assertEqual(len(bkcommon.compare(a, b)), 1)
        b = json.loads(json.dumps(a)); b["tables"]["public.u"] = {"rows": 0, "md5": ""}; b["constraints"] = 2
        self.assertEqual(len(bkcommon.compare(a, b)), 2)

    # ---- sizing ----
    def test_50_sizing_adapts_to_hardware(self):
        big = sizing.size(12, 16)
        self.assertEqual((big["WEB_CONCURRENCY"], big["PG_SHARED_BUFFERS_MB"], big["IDENTITY_WORKERS"]), (3, 512, 2))
        small = sizing.size(2, 4)
        self.assertEqual((small["WEB_CONCURRENCY"], small["IDENTITY_WORKERS"]), (1, 1))
        self.assertLessEqual(sizing.size(64, 256)["WEB_CONCURRENCY"], 3)


if __name__ == "__main__":
    unittest.main()
