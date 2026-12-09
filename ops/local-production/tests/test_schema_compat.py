"""Schema identity and standby compatibility (owner decision D5): schema_compat, the agent heartbeat gate, the failback
gate, the deploy/upgrade gates and the app's expected-schema digests. Disposable PostgreSQL 18 clusters and synthetic
data only; nothing touches Neon, Cloud Run or any real database. Run with a python that has psycopg 3:

    services/identity-api/.venv/bin/python -m pytest ops/local-production/tests/test_schema_compat.py
"""
import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent_testlib as T  # noqa: E402

LP = T.LP
REPO = LP.parents[1]
sys.path.insert(0, str(LP / "lib"))
sys.path.insert(0, str(T.AGENT_DIR))
from billie_prod import schema_compat as sc  # noqa: E402

try:
    import psycopg  # noqa: E402
except ImportError:  # pragma: no cover
    psycopg = None

RAILS = ["20261201000000", "20261208160000"]
IDENT = ["0001_init", "0002_more"]


def git(*a):
    return subprocess.run(["git", "-C", str(REPO)] + list(a), capture_output=True, text=True).stdout.strip()


def snap(rails=RAILS, ident=IDENT, fp="f" * 64, complete=True):
    """A snapshot-shaped dict without a database."""
    d = {"v": 1, "rails": sc.summarize(rails), "identity": sc.summarize(ident), "fingerprint": fp, "tables": 3,
         "problems": [] if complete else ["public.schema_migrations missing"], "complete": complete,
         "versions": {"rails": list(rails), "identity": list(ident)}}
    d["id"] = sc._short(d["rails"]["digest"], d["identity"]["digest"], fp) if complete else None
    return d


class Identity(unittest.TestCase):
    def test_digest_is_order_independent_and_pinned_to_the_ruby_side(self):
        want = "2de1f3a72be1c8f5adb9257395b7c4836d27d203f7c4dea16e080910b08c651f"   # test/lib/billie_schema_version_test.rb
        self.assertEqual(sc.digest(["20261208160000", "20261206010000"]), want)
        self.assertEqual(sc.summarize(["20261208160000", "20261206010000"]), {"count": 2, "max": "20261208160000", "digest": want})

    def test_rails_file_names_follow_rails_including_engine_copies(self):
        ok = ["20261208160000_create_x.rb", "20190106013242_create_active_storage_tables.active_storage.rb"]
        for name in ok:
            self.assertTrue(sc.RAILS_FILE.fullmatch(name), name)
        for name in ("README.md", "create_x.rb", "20261208160000_create_x.rbx", "20261208160000.sql"):
            self.assertIsNone(sc.RAILS_FILE.fullmatch(name), name)

    def test_versions_from_a_directory(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / sc.RAILS_MIGRATIONS).mkdir(parents=True)
            (Path(d) / sc.IDENTITY_MIGRATIONS).mkdir(parents=True)
            for n in ("20261201000000_a.rb", "20261208160000_b.rb", "notes.txt"):
                (Path(d) / sc.RAILS_MIGRATIONS / n).write_text("")
            for n in ("0001_init.sql", "0002_more.sql", "README.md"):
                (Path(d) / sc.IDENTITY_MIGRATIONS / n).write_text("")
            self.assertEqual(sorted(sc.migration_versions_in_dir(d)[0]), RAILS)
            self.assertEqual(sorted(sc.migration_versions_in_dir(d)[1]), IDENT)

    def test_expected_from_git_reads_the_committed_migrations(self):
        exp = sc.expected_from_git("HEAD")
        self.assertTrue(exp["complete"], exp["problems"])
        n = len(git("ls-tree", "-r", "--name-only", "HEAD", "--", "db/migrate").splitlines())
        self.assertEqual(exp["rails"]["count"], n)
        self.assertEqual(exp["versions"]["rails"], sorted(exp["versions"]["rails"]))
        self.assertEqual(exp["identity"]["max"], max(exp["versions"]["identity"]))

    def test_the_identity_digest_equals_the_one_identity_api_publishes(self):
        if git("status", "--porcelain", "--", sc.IDENTITY_MIGRATIONS):
            self.skipTest("uncommitted Identity migration changes")
        sys.path.insert(0, str(REPO / "services" / "identity-api"))
        try:
            from identity_api import schema_version
        except ImportError:
            self.skipTest("identity_api not importable")
        self.assertEqual(sc.expected_from_git("HEAD")["identity"], schema_version.expected())

    def test_unknown_commit_is_unverifiable_not_an_exception(self):
        exp = sc.expected_from_git("0" * 40)
        self.assertFalse(exp["complete"])
        self.assertEqual(sc.compare(snap(), exp, "image")["relation"], "unverifiable")

    def test_standby_release_record_round_trips_and_matches_git(self):
        head = git("rev-parse", "HEAD")
        with tempfile.TemporaryDirectory() as d:
            path = sc.write_standby_release(d, head, head)
            rec = sc.read_standby_release(path)
            self.assertEqual(rec["schema_migrations_version"], sc.expected_from_git(head)["rails"]["max"])
            exp, rexp = sc.expected_from_git(head), sc.expected_from_record(rec)
            self.assertEqual((rexp["rails"], rexp["identity"]), (exp["rails"], exp["identity"]))
            self.assertTrue(rexp["complete"])
        with self.assertRaises(ValueError):
            sc.standby_release_record("0" * 40, "0" * 40)

    def test_a_legacy_release_record_without_digests_is_unverifiable(self):
        rexp = sc.expected_from_record({"schema_migrations_version": "20261208160000"})
        self.assertFalse(rexp["complete"])
        self.assertEqual(sc.compare(snap(), rexp, "image", fingerprint=False)["relation"], "unverifiable")
        self.assertIsNone(sc.read_standby_release("/nonexistent/standby-release.json"))


class Compare(unittest.TestCase):
    def test_equal_is_the_only_compatible_relation(self):
        v = sc.compare(snap(), snap())
        self.assertEqual((v["ok"], v["relation"], v["reasons"]), (True, "equal", []))

    def test_standby_behind_by_an_additive_migration_is_still_not_compatible(self):
        v = sc.compare(snap(RAILS + ["20261209000000"]), snap())
        self.assertEqual((v["ok"], v["relation"]), (False, "standby-behind"))
        self.assertIn("rails migrations", v["reasons"][0])

    def test_standby_ahead_and_diverged(self):
        self.assertEqual(sc.compare(snap(), snap(RAILS + ["20261209000000"]))["relation"], "standby-ahead")
        self.assertEqual(sc.compare(snap(RAILS + ["20261209000000"]), snap(RAILS + ["20261210000000"]))["relation"], "diverged")
        self.assertEqual(sc.compare(snap(ident=IDENT + ["0003_x"]), snap(RAILS + ["20261209000000"]))["relation"], "diverged")

    def test_structural_fingerprint_difference_is_diverged(self):
        v = sc.compare(snap(fp="a" * 64), snap(fp="b" * 64))
        self.assertEqual((v["ok"], v["relation"]), (False, "diverged"))
        self.assertIn("fingerprint", v["reasons"][-1])

    def test_anything_unreadable_is_unverifiable(self):
        for a, b in ((snap(complete=False), snap()), (snap(), snap(complete=False)), (None, snap()), (snap(), None)):
            v = sc.compare(a, b)
            self.assertEqual((v["ok"], v["relation"]), (False, "unverifiable"))
        missing = snap()
        missing["fingerprint"] = None
        self.assertEqual(sc.compare(snap(), missing)["relation"], "unverifiable")

    def test_digest_only_comparison_still_detects_difference(self):
        a, b = snap(), snap(RAILS + ["20261209000000"])
        for s in (a, b):
            s.pop("versions")
        v = sc.compare(a, b)
        self.assertEqual((v["ok"], v["relation"]), (False, "diverged"))

    def test_image_comparison_ignores_the_fingerprint_the_image_cannot_have(self):
        exp = sc.expected_from_versions(RAILS, IDENT, "t")
        self.assertTrue(sc.compare(snap(), exp, "image", fingerprint=False)["ok"])
        self.assertFalse(sc.compare(snap(), exp, "image")["ok"])        # asking for a fingerprint it lacks: unverifiable
        self.assertEqual(sc.compare(snap(RAILS[:1]), exp, "image", fingerprint=False)["relation"], "standby-ahead")


class Urls(unittest.TestCase):
    def fetch(self, answers):
        def f(url):
            r = answers[url]
            if isinstance(r, Exception):
                raise r
            return r
        return f

    def test_running_deployment_digests(self):
        rails = sc.summarize(RAILS)
        ident = sc.summarize(IDENT)
        f = self.fetch({"http://r/up/schema": {"rails": rails}, "http://i/health": {"status": "ok", "schema": ident}})
        exp = sc.expected_from_urls("http://r/", "http://i", f)
        self.assertTrue(exp["complete"], exp["problems"])
        self.assertTrue(sc.compare(snap(), exp, "image", fingerprint=False)["ok"])

    def test_old_image_without_the_field_or_unreachable_is_unverifiable(self):
        f = self.fetch({"http://r/up/schema": OSError("down"), "http://i/health": {"status": "ok"}})
        exp = sc.expected_from_urls("http://r", "http://i", f)
        self.assertFalse(exp["complete"])
        self.assertEqual(len(exp["problems"]), 2)
        self.assertEqual(sc.compare(snap(), exp, "image", fingerprint=False)["relation"], "unverifiable")
        self.assertFalse(sc.expected_from_urls(None, None, f)["complete"])


class MigrationGate(unittest.TestCase):
    ADD = {"rails": {"verdict": "additive"}, "identity": {"verdict": "none"}}

    def test_migrations_need_a_standby_plan(self):
        self.assertEqual(sc.gate_migrations(self.ADD, False, False), [])
        self.assertEqual(sc.gate_migrations(self.ADD, True, True), [])
        why = sc.gate_migrations(self.ADD, True, False)
        self.assertEqual(len(why), 1)
        self.assertIn("standby would diverge", why[0])

    def test_unchecked_migrations_are_refused_whatever_the_plan(self):
        unchecked = {"rails": {"verdict": "unchecked", "reason": "no ruby"}, "identity": {"verdict": "none"}}
        self.assertIn("unverifiable", sc.gate_migrations(unchecked, True, True)[0])
        review = {"rails": {"verdict": "review"}, "identity": {"verdict": "none"}}
        self.assertEqual(sc.gate_migrations(review, True, True), [])      # `--reviewed` (the owner's review) governs this one


class UpgradeAndDeploy(unittest.TestCase):
    def test_apply_refuses_migrations_without_a_standby_plan_before_touching_anything(self):
        from billie_prod import common, upgrade
        plan = {"sha": "a" * 40, "current": "b" * 40, "needs_review": [], "rails_migrations": ["db/migrate/1_x.rb"],
                "identity_migrations": [], "safety": {}, "policy": {}, "images": {}, "steps": [], "cloud_steps_manual": [],
                "rollback": "", "changed_files": 1, "other_database_paths": [], "schema": {"warnings": []},
                "refusals": sc.gate_migrations(MigrationGate.ADD, True, False)}
        ctx = common.Ctx()
        out = io.StringIO()
        with mock.patch.object(upgrade, "build_plan", return_value=plan), mock.patch.object(upgrade, "_step_rc") as backup, \
                mock.patch.object(upgrade.deploy, "deploy") as dep, contextlib.redirect_stdout(out):
            rc = upgrade.run(ctx, mock.Mock(apply=True, neon=False, reviewed=True))
        self.assertEqual(rc, 2)
        backup.assert_not_called()
        dep.assert_not_called()
        self.assertIn("standby would diverge", out.getvalue())

    def test_plan_reports_standby_step_refusals_and_cloud_image_schema(self):
        from billie_prod import deploy, upgrade
        head = git("rev-parse", "HEAD")
        base = git("rev-parse", "HEAD~30")
        args = mock.Mock(sha=head, neon=False, rails_image_commit=base, identity_image_commit=base)
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {"BILLIE_PROD_BASE": d}):
            deploy.ensure_control_dir()
            deploy.save_state({"current": base, "previous": None, "history": [base]})
            plan = upgrade.build_plan(mock.Mock(say=lambda *_: None), args)
        migrated = bool(plan["rails_migrations"] or plan["identity_migrations"])
        self.assertEqual(bool(plan["refusals"]), migrated)
        self.assertEqual([s["id"] for s in plan["steps"]][-2:], ["health", "standby-check"])
        self.assertIn("schema_compat.py compare", plan["steps"][-1]["cmd"])
        self.assertTrue(plan["schema"]["release_complete"])
        self.assertTrue(any("record-cloud" in line for line in plan["cloud_steps_manual"]))

    def test_deploy_gate_refuses_new_migrations_it_cannot_confirm(self):
        from billie_prod import deploy
        head = git("rev-parse", "HEAD")
        older = git("rev-list", "-n", "1", "--before=2026-12-05", "HEAD")
        new = (set(sc.expected_from_git(head)["versions"]["rails"]) - set(sc.expected_from_git(older)["versions"]["rails"]))
        say = mock.Mock()
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {"BILLIE_PROD_BASE": d}):
            if new:
                with self.assertRaises(SystemExit) as e:
                    deploy.schema_gate(mock.Mock(say=say), head, older)
                self.assertIn("unverifiable is not compatible", str(e.exception))
            rec = deploy.schema_gate(mock.Mock(say=say), head, head)       # nothing new, database unreadable: continue, unverified
            self.assertEqual(rec["status"], "unverified")
            self.assertIn("unverified", say.call_args[0][0])
            with self.assertRaises(SystemExit) as e:
                deploy.schema_gate(mock.Mock(say=say), "0" * 40, head)
            self.assertIn("cannot read the migrations", str(e.exception))


    def test_deploy_gate_reads_a_prepared_release_directory(self):
        from billie_prod import deploy
        with tempfile.TemporaryDirectory() as d:
            rel = Path(d) / "base" / "releases" / ("ab" * 20)          # a composed release: its id is a tree, not a commit
            (rel / sc.RAILS_MIGRATIONS).mkdir(parents=True)
            (rel / sc.IDENTITY_MIGRATIONS).mkdir(parents=True)
            (rel / sc.RAILS_MIGRATIONS / "20261208160000_x.rb").write_text("")
            (rel / sc.IDENTITY_MIGRATIONS / "0001_init.sql").write_text("")
            with mock.patch.dict(os.environ, {"BILLIE_PROD_BASE": str(Path(d) / "base")}):
                rec = deploy.schema_gate(mock.Mock(say=mock.Mock()), "ab" * 20, None, rel)
                self.assertEqual((rec["expected_rails_max"], rec["expected_identity_max"]), ("20261208160000", "0001_init"))
                empty = Path(d) / "base" / "releases" / ("cd" * 20)
                empty.mkdir(parents=True)
                with self.assertRaises(SystemExit) as e:                  # no migrations anywhere: not a verifiable release
                    deploy.schema_gate(mock.Mock(say=mock.Mock()), "cd" * 20, None, empty)
                self.assertIn("cannot read the migrations", str(e.exception))


@unittest.skipUnless(T.HAVE_PG and psycopg is not None, "needs PostgreSQL 18 binaries and psycopg 3")
class WithClusters(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.local = T.Cluster("sc-local")
        cls.neon = T.Cluster("sc-neon", logical=False)
        T.make_prod(cls.local)
        T.make_prod(cls.neon, with_slot=False)
        cls.base = Path(tempfile.mkdtemp(prefix="ba-sc-", dir="/tmp"))
        cls.coord = T.FakeCoordinator(lease_ms=6000)
        cls.saved = dict(os.environ)
        os.environ.update(T.agent_env(cls.local, cls.base, cls.coord.url, BILLIE_SYNC_TARGET_URL=cls.neon.url("billie_production"),
                                      BILLIE_SYNC_VERIFY_HOUR=0, BILLIE_AGENT_PYTHON=sys.executable))
        from billie_agent import config
        cls.cfg = config.Config()
        cls.ns = sc.load_neon_sync(LP / "sync")

    @classmethod
    def tearDownClass(cls):
        cls.coord.close()
        cls.local.stop()
        cls.neon.stop()
        shutil.rmtree(cls.base, ignore_errors=True)
        os.environ.clear()
        os.environ.update(cls.saved)

    def q(self, cluster, sql):
        return cluster.sql(sql, db="billie_production")

    def snap(self, cluster, versions=True):
        with psycopg.connect(cluster.dsn("billie_production"), autocommit=True) as c:
            return sc.snapshot(c, self.ns, with_versions=versions)

    def tearDown(self):
        for cl in (self.local, self.neon):
            self.q(cl, "DELETE FROM public.schema_migrations WHERE version NOT IN ('20261201000000', '20261208160000')")
            self.q(cl, "ALTER TABLE public.accounts DROP COLUMN IF EXISTS extra")
        for f in ("standby-release.json", "failback.lock"):
            (self.cfg.state / f).unlink() if (self.cfg.state / f).exists() else None


class Database(WithClusters):
    def test_snapshot_of_a_complete_database(self):
        s = self.snap(self.local)
        self.assertTrue(s["complete"], s["problems"])
        self.assertEqual((s["rails"]["max"], s["rails"]["count"], s["identity"]["max"]), ("20261208160000", 2, "0002_more"))
        self.assertEqual(s["rails"], sc.summarize(RAILS))
        self.assertEqual(len(s["id"]), 16)
        self.assertGreater(s["tables"], 3)
        self.assertNotIn("versions", self.snap(self.local, versions=False))
        b = sc.brief(s)
        self.assertEqual((b["id"], b["rails_max"], b["identity_max"]), (s["id"], "20261208160000", "0002_more"))
        self.assertNotIn("versions", b)

    def test_equal_clusters_are_compatible_and_the_neon_stand_in_excludes_its_write_fence(self):
        v = sc.compare(self.snap(self.local), self.snap(self.neon))
        self.assertEqual((v["ok"], v["relation"]), (True, "equal"), v)

    def test_a_migration_only_on_local_makes_the_standby_behind(self):
        self.q(self.local, "INSERT INTO public.schema_migrations VALUES ('20261209000000')")
        v = sc.compare(self.snap(self.local), self.snap(self.neon))
        self.assertEqual((v["ok"], v["relation"]), (False, "standby-behind"), v)

    def test_a_structural_change_only_on_neon_is_diverged(self):
        self.q(self.neon, "ALTER TABLE public.accounts ADD COLUMN extra text")
        v = sc.compare(self.snap(self.local), self.snap(self.neon))
        self.assertEqual((v["ok"], v["relation"]), (False, "diverged"), v)

    def test_missing_migration_tables_are_unverifiable_not_an_error(self):
        self.q(self.neon, "ALTER TABLE identity.schema_migrations RENAME TO schema_migrations_hidden")
        try:
            s = self.snap(self.neon)
            self.assertFalse(s["complete"])
            self.assertIsNone(s["id"])
            self.assertIn("identity.schema_migrations missing", s["problems"])
            self.assertEqual(sc.compare(self.snap(self.local), s)["relation"], "unverifiable")
        finally:
            self.q(self.neon, "ALTER TABLE identity.schema_migrations_hidden RENAME TO schema_migrations")

    def run_cli(self, *args, **env):
        e = {k: v for k, v in os.environ.items() if not k.startswith("BILLIE_SCHEMA") and k not in ("BILLIE_SYNC_SOURCE_URL", "BILLIE_SYNC_TARGET_URL")}
        e.update({k: str(v) for k, v in env.items()})
        return subprocess.run([sys.executable, "-I", str(Path(sc.__file__))] + list(args), env=e, capture_output=True, text=True, timeout=120)

    def test_cli_compare_exit_codes_and_no_secrets_printed(self):
        loc, neo = self.local.url("billie_production"), self.neon.url("billie_production")
        r = self.run_cli("compare", BILLIE_SCHEMA_LOCAL_URL=loc, BILLIE_SCHEMA_STANDBY_URL=neo)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertTrue(json.loads(r.stdout)["standby"]["ok"])
        self.q(self.neon, "INSERT INTO public.schema_migrations VALUES ('20261209000000')")
        r = self.run_cli("compare", BILLIE_SCHEMA_LOCAL_URL=loc, BILLIE_SCHEMA_STANDBY_URL=neo)
        self.assertEqual(r.returncode, 3, r.stdout)
        self.assertEqual(json.loads(r.stdout)["standby"]["relation"], "standby-ahead")
        self.assertNotIn(neo, r.stdout + r.stderr)
        r = self.run_cli("compare", BILLIE_SCHEMA_LOCAL_URL=loc, BILLIE_SCHEMA_STANDBY_URL=neo.replace(":%d/" % self.neon.port, ":1/"))
        self.assertEqual(r.returncode, 4, r.stdout)
        self.assertEqual(json.loads(r.stdout)["standby"]["relation"], "unverifiable")
        r = self.run_cli("compare", BILLIE_SCHEMA_LOCAL_URL=loc)
        self.assertEqual(r.returncode, 4)
        r = self.run_cli("snapshot", "--versions", BILLIE_SCHEMA_LOCAL_URL=loc)
        self.assertEqual(json.loads(r.stdout)["versions"], {"rails": RAILS, "identity": IDENT})
        r = self.run_cli("snapshot")
        self.assertEqual(r.returncode, 4)

    def test_cli_compare_against_the_image_expectation(self):
        loc = self.local.url("billie_production")
        r = self.run_cli("compare", "--no-standby", "--expected-sha", "HEAD", BILLIE_SCHEMA_LOCAL_URL=loc)
        # the fixture database has 2 synthetic migrations, the real image expects hundreds: diverged or ahead, never ok
        self.assertEqual(r.returncode, 3, r.stdout + r.stderr)
        self.assertFalse(json.loads(r.stdout)["image"]["ok"])


class DeployGateWithDatabase(WithClusters):
    def test_deploy_refuses_a_release_that_needs_migrations_the_database_lacks(self):
        from billie_prod import deploy
        with tempfile.TemporaryDirectory() as d:
            base = Path(d) / "base"
            (base / "runtime" / "identity-venv" / "bin").mkdir(parents=True)
            py = base / "runtime" / "identity-venv" / "bin" / "python"      # a wrapper keeps the test venv's site-packages
            py.write_text('#!/bin/sh\nexec "%s" "$@"\n' % sys.executable)
            py.chmod(0o755)
            rel = base / "releases" / ("ab" * 20)
            (rel / sc.RAILS_MIGRATIONS).mkdir(parents=True)
            (rel / sc.IDENTITY_MIGRATIONS).mkdir(parents=True)
            for v in RAILS:
                (rel / sc.RAILS_MIGRATIONS / ("%s_x.rb" % v)).write_text("")
            for v in IDENT:
                (rel / sc.IDENTITY_MIGRATIONS / ("%s.sql" % v)).write_text("")
            env = {"BILLIE_PROD_BASE": str(base), "BILLIE_PROD_PG_PORT": str(self.local.port)}
            with mock.patch.dict(os.environ, env):
                url = deploy.migrator_env()[0]
                self.assertTrue(url.startswith("postgresql://billie_migrator@127.0.0.1:%d/" % self.local.port))
                rec = deploy.schema_gate(mock.Mock(say=mock.Mock()), "ab" * 20, None, rel)
                self.assertEqual(rec["status"], "applied")
                (rel / sc.RAILS_MIGRATIONS / "20261209000000_new.rb").write_text("")
                with self.assertRaises(SystemExit) as e:
                    deploy.schema_gate(mock.Mock(say=mock.Mock()), "ab" * 20, None, rel)
                self.assertIn("billie-production upgrade", str(e.exception))
                self.assertIn("1 Rails and 0 Identity", str(e.exception))
                self.q(self.local, "INSERT INTO public.schema_migrations VALUES ('20261209000000')")   # applied: now fine
                self.assertEqual(deploy.schema_gate(mock.Mock(say=mock.Mock()), "ab" * 20, None, rel)["status"], "applied")


class AgentGate(WithClusters):
    def agent(self):
        from billie_agent import agent
        a = agent.Agent(self.cfg, enable_scheduler=False, health_fn=lambda: {"rails": True, "identity": True, "postgres": True})
        a.schema.ttl = 0
        return a

    def record(self, rails=RAILS, ident=IDENT):
        rec = {"schema_migrations_version": max(rails), "rails_count": len(rails), "rails_digest": sc.digest(rails),
               "identity_version": max(ident), "identity_count": len(ident), "identity_digest": sc.digest(ident)}
        (self.cfg.state / "standby-release.json").write_text(json.dumps(rec))

    def test_the_heartbeat_carries_the_local_schema_identity(self):
        a = self.agent()
        body = a.build_body()
        want = self.snap(self.local, versions=False)
        self.assertEqual(body["schema"]["id"], want["id"])
        self.assertEqual((body["schema"]["rails_max"], body["schema"]["identity_max"]), ("20261208160000", "0002_more"))
        self.assertNotIn("versions", body["schema"])
        self.assertEqual(body["schema"]["relation"], "unverifiable")      # no Cloud Run record yet
        self.assertIs(body["standby_schema_ok"], False)

    def test_standby_schema_ok_needs_every_part_verified_and_equal(self):
        a = self.agent()
        a.sync.s.update(last_rc=0, neon_schema_version="20261208160000")   # the sync scheduler attests the Neon side
        self.assertIs(a.build_body()["standby_schema_ok"], False)           # no record
        self.record()
        body = a.build_body()
        self.assertEqual(body["schema"]["relation"], "equal")
        self.assertIs(body["standby_schema_ok"], True)
        self.q(self.local, "INSERT INTO public.schema_migrations VALUES ('20261209000000')")   # local ahead of the image
        body = a.build_body()
        self.assertEqual(body["schema"]["relation"], "diverged")           # the image record has digests only
        self.assertIs(body["standby_schema_ok"], False)
        self.q(self.local, "DELETE FROM public.schema_migrations WHERE version = '20261209000000'")
        self.assertIs(a.build_body()["standby_schema_ok"], True)
        a.sync.s["last_rc"] = 4                                             # sync saw a structural drift
        self.assertIs(a.build_body()["standby_schema_ok"], False)
        a.sync.s["last_rc"] = 0
        self.record(RAILS + ["20261209000000"])                             # the Cloud Run image expects a newer schema
        self.assertIs(a.build_body()["standby_schema_ok"], False)
        (self.cfg.state / "standby-release.json").write_text(json.dumps({"schema_migrations_version": "20261208160000"}))
        self.assertIs(a.build_body()["standby_schema_ok"], False)           # legacy record without digests

    def test_unreachable_database_reports_no_schema_and_not_ok(self):
        a = self.agent()
        a.sync.s.update(last_rc=0, neon_schema_version="20261208160000")
        self.record()
        a.cfg.pg_dsn = self.local.dsn("billie_production").replace("port=%d" % self.local.port, "port=1")
        a.health_fn = lambda: {"rails": True, "identity": True, "postgres": False}
        body = a.build_body()
        self.assertIs(body["standby_schema_ok"], False)
        self.assertNotIn("schema", body)
        a.cfg.pg_dsn = self.local.dsn("billie_production")


class FailbackGate(WithClusters):
    def failback(self):
        from billie_agent import control, failback, notify, util
        self.coord.set(mode="failback", writer="none", epoch=5)
        fb = failback.Failback(self.cfg, control.ControlClient(self.coord.url, T.KEY), util.Log(self.cfg.logs, stderr=False),
                               notify.Notifier(self.cfg.state, osascript="0"), out=lambda *_: None)
        return fb, failback

    def test_equal_schemas_pass_the_gate_in_a_dry_run(self):
        fb, _ = self.failback()
        res = fb.run(dry_run=True)
        self.assertTrue(res["ok"])

    def test_failback_refuses_when_the_schemas_differ_before_anything_is_touched(self):
        fb, mod = self.failback()
        self.q(self.neon, "INSERT INTO public.schema_migrations VALUES ('20261209000000')")
        with self.assertRaises(mod.FailbackError) as e:
            fb.run(dry_run=True)
        self.assertIn("schema compatibility not verified", str(e.exception))
        self.assertIn("standby-ahead", str(e.exception))
        self.assertFalse((self.cfg.state / "failback.lock").exists())
        self.assertEqual(self.local.sql("SELECT count(*) FROM pg_database WHERE datname LIKE 'billie_production_%'")[0][0], 0)
        self.assertEqual(self.q(self.neon, "SELECT writer FROM billie_release.write_fence")[0][0], "local")   # fence untouched

    def test_failback_refuses_a_structural_difference_and_an_unverifiable_neon(self):
        fb, mod = self.failback()
        self.q(self.neon, "ALTER TABLE public.accounts ADD COLUMN extra text")
        with self.assertRaises(mod.FailbackError) as e:
            fb.run()
        self.assertIn("diverged", str(e.exception))
        self.q(self.neon, "ALTER TABLE public.accounts DROP COLUMN extra")
        self.q(self.neon, "ALTER TABLE public.schema_migrations RENAME TO schema_migrations_hidden")
        try:
            with self.assertRaises(mod.FailbackError) as e:
                fb.run()
            self.assertIn("unverifiable", str(e.exception))
        finally:
            self.q(self.neon, "ALTER TABLE public.schema_migrations_hidden RENAME TO schema_migrations")


if __name__ == "__main__":
    unittest.main()
