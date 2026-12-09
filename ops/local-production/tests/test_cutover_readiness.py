"""cutover/readiness.py: BLOCKED/FAIL/PASS semantics against scratch bases. No network, no sudo, no secrets."""
import datetime
import importlib.util
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

LP = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("readiness", str(LP / "cutover" / "readiness.py"))
R = importlib.util.module_from_spec(spec)
spec.loader.exec_module(R)

TREE = "ab" * 20
SENTINEL = "SENTINEL-SECRET-VALUE-9f3"


class ReadinessTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="readiness-test-"))
        self.addCleanup(shutil.rmtree, str(self.tmp), True)
        self.base = self.tmp / "base"
        self.ctx = R.Ctx(self.base, True, False, TREE)

    def deploy(self, sha=TREE, schema_ok=True, base="9" * 40):
        rel = self.base / "releases" / sha
        (rel / "db").mkdir(parents=True)
        (rel / "db" / "schema.rb").write_text("ActiveRecord::Schema[8.0].define(version: 2026_11_20_000001) do\nend\n")
        (rel / "RELEASE").write_text(json.dumps({"sha": sha, "base": base, "overlays": ["c" * 40],
                                                 "schema_identical_to_base": {"paths": {"db": schema_ok}}}))
        link = self.base / "releases" / "current"
        if link.is_symlink():
            link.unlink()
        link.symlink_to(sha)

    def test_whole_script_blocked_not_failed_before_owner_step(self):
        r = subprocess.run([sys.executable, str(LP / "cutover" / "readiness.py"), "--offline", "--json", "--base", str(self.base)],
                           stdout=subprocess.PIPE, universal_newlines=True)
        d = json.loads(r.stdout)
        by = {c["check"]: c["status"] for c in d["checks"]}
        self.assertEqual(r.returncode, 3)
        self.assertFalse(d["ready"])
        self.assertEqual(by["privileged"], "BLOCKED")
        self.assertEqual(by["cluster"], "BLOCKED")
        self.assertEqual(by["release"], "BLOCKED")
        self.assertNotIn("FAIL", by.values())
        self.assertEqual(set(by), {k for k, _, _ in R.CHECKS})

    def test_release_checks(self):
        self.assertEqual(R.check_release(self.ctx)[0], "BLOCKED")
        self.deploy()
        self.assertEqual(R.check_release(self.ctx)[0], "PASS")
        self.deploy(sha="cd" * 20)
        st, detail = R.check_release(self.ctx)
        self.assertEqual(st, "FAIL")
        self.assertIn("cutover release", detail)

    def test_schema_requires_unchanged_schema_flags(self):
        self.ctx.results["cluster"] = ("BLOCKED", "")
        self.deploy(schema_ok=False)
        self.assertEqual(R.check_schema(self.ctx)[0], "FAIL")

    def test_secrets_names_only_and_values_never_printed(self):
        sd = self.base / "secrets"
        (sd / "db").mkdir(parents=True)
        m = json.loads((LP / "migration" / "secrets.json").read_text())
        files = {}
        for e in m["env"]:
            if e["required"]:
                files.setdefault(e["file"], []).append("%s='%s'" % (e["var"], SENTINEL))
        for f, lines in files.items():
            (sd / f).write_text("\n".join(lines) + "\n")
        (sd / "db" / "rails.pgpass").write_text("x")
        (sd / "db" / "identity.pgpass").write_text("x")
        st, detail = R.check_secrets(self.ctx)
        self.assertEqual((st, SENTINEL in detail), ("PASS", False))
        text = (sd / "rails.env").read_text().replace("AI_CREDENTIALS_PRIMARY_KEY='%s'" % SENTINEL, "")
        (sd / "rails.env").write_text(text)
        st, detail = R.check_secrets(self.ctx)
        self.assertEqual(st, "FAIL")
        self.assertIn("AI_CREDENTIALS_PRIMARY_KEY", detail)
        self.assertNotIn(SENTINEL, detail)

    def test_backup_freshness(self):
        state = self.base / "state"
        state.mkdir(parents=True)
        def write(hours, result="passed"):
            ts = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")
            (state / "backup-status.json").write_text(json.dumps({"last_result": result, "last_success_at": ts}))
        write(2)
        self.assertEqual(R.check_backups(self.ctx)[0], "PASS")
        write(30)
        self.assertEqual(R.check_backups(self.ctx)[0], "FAIL")
        write(1, "failed")
        self.assertEqual(R.check_backups(self.ctx)[0], "FAIL")

    def test_fence_not_checked_without_flag(self):
        self.assertEqual(R.check_fence(self.ctx)[0], "BLOCKED")
        self.assertIn("not contacted", R.check_fence(self.ctx)[1])

    def test_env_names_ignores_empty_values(self):
        p = self.tmp / "e.env"
        p.write_text("A='x'\nB=''\n# C=1\nexport D=2\n")
        self.assertEqual(R.env_names(p), {"A", "D"})


class PublicEnvTest(unittest.TestCase):
    def svc(self, env):
        return {"spec": {"template": {"spec": {"containers": [{"env": env}]}}}}

    def test_derive(self):
        spec2 = importlib.util.spec_from_file_location("public_env", str(LP / "cutover" / "public_env.py"))
        P = importlib.util.module_from_spec(spec2)
        spec2.loader.exec_module(P)
        rails = self.svc([{"name": "BILLIE_DB_ENV", "value": "production"}, {"name": "BILLIE_DB_HOST", "value": "x.neon.tech"},
                          {"name": "BILLIE_DB_NAME", "value": "neondb"}, {"name": "BILLIE_DB_TARGET_ID", "value": "t" * 20},
                          {"name": "WEB_CONCURRENCY", "value": "8"}, {"name": "BILLIE_PUBLIC_HOSTS", "value": "api.a.com,a.com"},
                          {"name": "X_FILE", "value": "/secrets/k/key"}, {"name": "DATABASE_URL", "valueFrom": {"secretKeyRef": {}}},
                          {"name": "BASE_URL", "value": "https://a.com"}, {"name": "EMPTY", }])
        ident = self.svc([{"name": "BILLIE_PUBLIC_HOSTS", "value": "id.a.com"}, {"name": "BILLIE_DB_TARGET_ID", "value": "t" * 20},
                          {"name": "TOKEN_HMAC_KEY", "valueFrom": {}}, {"name": "UVICORN_WORKERS", "value": "2"}])
        env = P.derive(rails, ident)
        self.assertEqual(env["BILLIE_DB_PROVIDER"], "local-production")
        self.assertEqual((env["BILLIE_DB_HOST"], env["BILLIE_DB_NAME"]), ("127.0.0.1", "billie_production"))
        self.assertEqual(env["BILLIE_PUBLIC_HOSTS"], "api.a.com,a.com,id.a.com")
        for gone in ("WEB_CONCURRENCY", "UVICORN_WORKERS", "X_FILE", "DATABASE_URL", "TOKEN_HMAC_KEY"):
            self.assertNotIn(gone, env)
        self.assertEqual(env["EMPTY"], "")
        with self.assertRaises(SystemExit):
            P.derive(self.svc([{"name": "A", "value": "1"}, {"name": "BILLIE_DB_TARGET_ID", "value": "t" * 20}]),
                     self.svc([{"name": "A", "value": "2"}]))
        with self.assertRaises(SystemExit):
            P.derive(self.svc([{"name": "OPENAI_API_KEY", "value": "sk-xxx"}, {"name": "BILLIE_DB_TARGET_ID", "value": "t" * 20}]), ident)
        tmp = Path(tempfile.mkdtemp(prefix="pubenv-"))
        self.addCleanup(shutil.rmtree, str(tmp), True)
        (tmp / "r.json").write_text(json.dumps(rails))
        (tmp / "i.json").write_text(json.dumps(ident))
        out = tmp / "secrets" / "production-public.env"
        self.assertEqual(P.main(["--from-json", str(tmp / "r.json"), str(tmp / "i.json"), "--out", str(out)]), 0)
        self.assertEqual(oct(out.stat().st_mode & 0o777), "0o640")
        ctx = R.Ctx(tmp, True, False, "")
        self.assertEqual(R.check_public_env(ctx)[0], "PASS")
        out.write_text(out.read_text().replace("local-production", "neon"))
        self.assertEqual(R.check_public_env(ctx)[0], "FAIL")


class FreezePatchTest(unittest.TestCase):
    def test_worker_freeze_patch_applies_and_passes_worker_tests(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")
        cf = LP.parents[1] / "ops" / "cloudflare"
        tmp = Path(tempfile.mkdtemp(prefix="freeze-patch-"))
        self.addCleanup(shutil.rmtree, str(tmp), True)
        dst = tmp / "ops" / "cloudflare"
        dst.mkdir(parents=True)
        for f in ("worker.mjs", "worker.test.mjs", "coordinator.mjs"):
            shutil.copy(str(cf / f), str(dst / f))
        if "writeFrozen" not in (dst / "worker.mjs").read_text():
            r = subprocess.run(["patch", "-p1", "-s", "-i", str(LP / "cutover" / "worker-write-freeze.patch")], cwd=str(tmp),
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True)
            self.assertEqual(r.returncode, 0, r.stdout)
        r = subprocess.run([node, "--test", "worker.test.mjs"], cwd=str(dst), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           universal_newlines=True)
        self.assertEqual(r.returncode, 0, r.stdout[-800:])
        self.assertIn("WRITE_FREEZE=1 answers 503", r.stdout)


if __name__ == "__main__":
    unittest.main()
