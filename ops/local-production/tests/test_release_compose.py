"""Release composer: base + overlay commits + tooling -> deterministic tree id. Synthetic repository, no network."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
LP = HERE.parent
sys.path.insert(0, str(LP / "release"))
sys.path.insert(0, str(LP.parents[1] / "ops" / "cloud-run"))
sys.path.insert(0, str(LP / "lib"))
import compose  # noqa: E402

GENV = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid", "GIT_COMMITTER_NAME": "t",
        "GIT_COMMITTER_EMAIL": "t@example.invalid", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1"}


class Repo:
    def __init__(self, d: Path):
        self.d = d
        d.mkdir(parents=True)
        self.git("init", "-q", "-b", "main")

    def git(self, *a, input=None):
        r = subprocess.run(["git", "-C", str(self.d)] + list(a), env=dict(os.environ, **GENV), input=input,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
        assert r.returncode == 0, (a, r.stderr)
        return r.stdout.strip()

    def commit(self, files: dict, msg: str, delete=()):
        for rel, body in files.items():
            p = self.d / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            if isinstance(body, bytes):
                p.write_bytes(body)
            else:
                p.write_text(body)
        for rel in delete:
            (self.d / rel).unlink()
        self.git("add", "-f", "--", ".")     # scratch repository only
        self.git("commit", "-q", "-m", msg)
        return self.git("rev-parse", "HEAD")


class ComposeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp(prefix="compose-test-"))
        cls.repo = Repo(cls.tmp / "repo")
        r = cls.repo
        cls.base = r.commit({"app/a.rb": "base\n", "db/schema.rb": "schema v1\n", "db/migrate/001_x.rb": "m1\n",
                             "docs/x.md": "doc\n", "bin/tool": "#!/bin/sh\n", "ops/cloud-run/Dockerfile": "FROM x\n",
                             "services/identity-api/identity_api/migrations/0001.sql": "-- 1\n",
                             "blob.bin": bytes(range(256))}, "base")
        os.chmod(str(r.d / "bin/tool"), 0o755)
        r.git("update-index", "--chmod=+x", "bin/tool")
        r.git("commit", "-q", "-m", "mode")
        cls.base = r.git("rev-parse", "HEAD")
        cls.overlay = r.commit({"app/a.rb": "base\noverlay\n", "lib/new.rb": "new\n", "docs/APP.md": "docs of overlay\n",
                                "blob.bin": bytes(reversed(range(256)))}, "overlay one")
        cls.feature = r.commit({"app/feature.rb": "feature\n", "db/migrate/002_feature.rb": "m2\n", "db/schema.rb": "schema v2\n"}, "feature")
        cls.bad = r.commit({"db/migrate/003_in_overlay.rb": "m3\n"}, "bad overlay")
        cls.tooling_old = r.commit({"ops/local-production/bin/run": "run1\n", "ops/local-production/campaign/s.sh": "c\n",
                                    "ops/local-production/release/overlay.json": "{}\n"}, "tooling v1")
        cls.tooling = r.commit({"ops/local-production/bin/run": "run2\n"}, "tooling v2")
        # a later main commit that must stay out of the release
        r.commit({"app/later.rb": "later\n", "ops/local-production/bin/run": "run3\n"}, "later")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(str(cls.tmp), ignore_errors=True)

    def manifest(self, **kw):
        m = {"base": self.base, "overlays": [self.overlay], "overlay_exclude": ["docs/"],
             "tooling": {"commit": self.tooling, "path": "ops/local-production",
                         "exclude": ["ops/local-production/campaign", "ops/local-production/release"]},
             "schema_paths": ["db", "services/identity-api/identity_api/migrations"], "allow_schema_change": False}
        m.update(kw)
        p = self.tmp / ("m%d.json" % len(list(self.tmp.glob("m*.json"))))
        p.write_text(json.dumps(m))
        return p

    def build(self, **kw):
        res = compose.compose(self.manifest(**kw), repo=self.repo.d)
        self.addCleanup(shutil.rmtree, str(res["scratch"]), True)
        return res

    def files(self, res):
        return set(res["git"].out("ls-tree", "-r", "--name-only", res["tree"]).splitlines())

    def test_contents_and_exclusions(self):
        res = self.build()
        files = self.files(res)
        self.assertIn("lib/new.rb", files)
        self.assertNotIn("docs/APP.md", files)            # overlay docs excluded
        self.assertIn("docs/x.md", files)                 # base docs untouched
        self.assertNotIn("app/feature.rb", files)         # later feature commit
        self.assertNotIn("app/later.rb", files)
        self.assertNotIn("db/migrate/002_feature.rb", files)
        self.assertEqual(res["git"].out("cat-file", "-p", res["tree"] + ":app/a.rb"), "base\noverlay")
        self.assertEqual(res["git"].out("cat-file", "-p", res["tree"] + ":db/schema.rb"), "schema v1")
        self.assertEqual(res["git"].out("cat-file", "-p", res["tree"] + ":ops/local-production/bin/run"), "run2")  # pinned tooling, not "later"
        self.assertNotIn("ops/local-production/campaign/s.sh", files)
        self.assertNotIn("ops/local-production/release/overlay.json", files)
        self.assertTrue(all(res["schema_identical_to_base"]["paths"].values()))
        self.assertEqual(res["overlay_files"], ["app/a.rb", "blob.bin", "lib/new.rb"])

    def test_binary_and_mode_preserved(self):
        res = self.build()
        raw = subprocess.run(["git", "cat-file", "blob", res["tree"] + ":blob.bin"], env=res["git"].env, stdout=subprocess.PIPE).stdout
        self.assertEqual(raw, bytes(reversed(range(256))))
        self.assertIn("100755", res["git"].out("ls-tree", res["tree"], "bin/tool"))

    def test_deterministic(self):
        a, b = self.build(), self.build()
        self.assertEqual(a["tree"], b["tree"])
        self.assertRegex(a["tree"], r"^[0-9a-f]{40}$")
        self.assertNotEqual(a["tree"], self.build(overlays=[]) ["tree"])

    def test_refuses_schema_overlay(self):
        with self.assertRaises(compose.ComposeError) as cm:
            compose.compose(self.manifest(overlays=[self.overlay, self.bad]), repo=self.repo.d)
        self.assertIn("schema", str(cm.exception))
        with self.assertRaises(compose.ComposeError):
            compose.compose(self.manifest(overlays=[self.feature]), repo=self.repo.d)
        res = compose.compose(self.manifest(overlays=[self.bad], allow_schema_change=True), repo=self.repo.d)
        self.addCleanup(shutil.rmtree, str(res["scratch"]), True)
        self.assertIn("db/migrate/003_in_overlay.rb", self.files(res))
        self.assertFalse(all(res["schema_identical_to_base"]["paths"].values()))

    def test_expected_tree_pin(self):
        good = self.build()["tree"]
        shutil.rmtree(str(compose.compose(self.manifest(expected_tree=good), repo=self.repo.d)["scratch"]), ignore_errors=True)
        with self.assertRaises(compose.ComposeError) as cm:
            compose.compose(self.manifest(expected_tree="0" * 40), repo=self.repo.d)
        self.assertIn("expected_tree", str(cm.exception))

    def test_overlay_must_apply(self):
        # overlay `later` touches a file the base does not have in that state: application_ordering is rejected, not guessed
        with self.assertRaises(compose.ComposeError):
            compose.compose(self.manifest(overlays=[self.tooling_old, self.overlay, self.overlay]), repo=self.repo.d)

    def test_repository_untouched(self):
        refs_before = self.repo.git("for-each-ref")
        index_before = (self.repo.d / ".git" / "index").read_bytes()
        res = self.build()
        self.assertEqual(self.repo.git("for-each-ref"), refs_before)
        self.assertEqual((self.repo.d / ".git" / "index").read_bytes(), index_before)
        self.assertEqual(self.repo.git("worktree", "list").count("\n"), 0)
        r = subprocess.run(["git", "-C", str(self.repo.d), "cat-file", "-e", res["tree"]], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.assertNotEqual(r.returncode, 0, "composite objects must not be written to the repository")

    def test_materialize_verify_and_deploy_accepts(self):
        res = self.build()
        out = self.tmp / ("out%s" % res["tree"][:6])
        out.mkdir(exist_ok=True)
        dest = compose.materialize(res, out)
        self.assertEqual(dest.name, res["tree"])
        rel = json.loads((dest / "RELEASE").read_text())
        for k in ("sha", "base", "overlays", "main_head_at_build", "built_at", "tooling", "overlay_files"):
            self.assertIn(k, rel)
        self.assertEqual(rel["sha"], res["tree"])
        self.assertEqual(rel["overlays"], [self.overlay])
        self.assertEqual(rel["main_head_at_build"], self.repo.git("rev-parse", "main"))
        self.assertTrue(compose.verify_dir(dest, self.repo.d)["ok"])
        (dest / "app" / "a.rb").write_text("tampered\n")
        self.assertFalse(compose.verify_dir(dest, self.repo.d)["ok"])
        # deploy.valid_release accepts a prepared directory laid out like this (id = 40-hex dir with matching RELEASE)
        env = dict(os.environ, BILLIE_PROD_BASE=str(self.tmp / "base"))
        (self.tmp / "base" / "releases").mkdir(parents=True, exist_ok=True)
        shutil.copytree(str(dest), str(self.tmp / "base" / "releases" / res["tree"]), symlinks=True)
        code = ("import sys; sys.path.insert(0, %r); from billie_prod import deploy; "
                "print(deploy.valid_release(%r) is not None)" % (str(LP / "lib"), res["tree"]))
        r = subprocess.run([sys.executable, "-c", code], env=env, stdout=subprocess.PIPE, universal_newlines=True)
        self.assertEqual(r.stdout.strip(), "True")

    def test_tarball_deterministic(self):
        res = self.build()
        a, b = self.tmp / "a.tgz", self.tmp / "b.tgz"
        self.assertEqual(compose.write_tarball(res, a), compose.write_tarball(self.build(), b))


class RealManifestTest(unittest.TestCase):
    def test_real_manifest_matches_pin(self):
        m = json.loads((LP / "release" / "overlay.json").read_text())
        root = compose.repo_root()
        for ref in [m["base"]] + m["overlays"] + [m["tooling"]["commit"]]:
            if subprocess.run(["git", "-C", str(root), "cat-file", "-e", ref + "^{commit}"], stderr=subprocess.DEVNULL).returncode != 0:
                self.skipTest("commit %s not in this clone" % ref)
        res = compose.compose(LP / "release" / "overlay.json")      # raises on expected_tree mismatch or any schema difference
        try:
            self.assertEqual(res["tree"], m["expected_tree"])
            self.assertTrue(all(res["schema_identical_to_base"]["paths"].values()))
            self.assertEqual(len(res["overlays"]), len(m["overlays"]))
            self.assertFalse([f for f in res["overlay_files"] if f.startswith(("docs/", "db/"))])
        finally:
            shutil.rmtree(str(res["scratch"]), ignore_errors=True)


class DeployFromDirTest(unittest.TestCase):
    """release/deploy-from-dir.patch (until deploy.py has --from-dir): a prepared composite directory deploys, and the
    result passes deploy.valid_release, switches `current` and keeps the composer's RELEASE fields."""

    def test_deploy_prepared_directory(self):
        tmp = Path(tempfile.mkdtemp(prefix="deploy-dir-test-"))
        self.addCleanup(shutil.rmtree, str(tmp), True)
        ex = tmp / "ex" / "ops" / "local-production"
        for sub in ("bin", "lib", "config"):
            shutil.copytree(str(LP / sub), str(ex / sub), ignore=shutil.ignore_patterns("__pycache__"))
        if "from_dir" not in (ex / "lib/billie_prod/deploy.py").read_text():
            r = subprocess.run(["patch", "-p1", "-s", "-i", str(LP / "release" / "deploy-from-dir.patch")], cwd=str(tmp / "ex"),
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        tree = "ab" * 20
        rel = tmp / "prep" / tree
        (rel / "app").mkdir(parents=True)
        (rel / "app" / "x.rb").write_text("x\n")
        # the schema gate reads the release's own migration files; a prepared release without any is refused
        (rel / "db" / "migrate").mkdir(parents=True)
        (rel / "db" / "migrate" / "20260101000000_create_x.rb").write_text("# fixture\n")
        (rel / "services" / "identity-api" / "identity_api" / "migrations").mkdir(parents=True)
        (rel / "services" / "identity-api" / "identity_api" / "migrations" / "0001_init.sql").write_text("-- fixture\n")
        (rel / "RELEASE").write_text(json.dumps({"sha": tree, "base": "c" * 40, "overlays": ["d" * 40]}))
        env = dict(os.environ, BILLIE_PROD_BASE=str(tmp / "base"))
        cli = str(ex / "bin" / "billie-production")
        r = subprocess.run([cli, "deploy", "--from-dir", str(rel), "--skip-deps"], env=env, stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, universal_newlines=True)
        self.assertEqual(r.returncode, 0, r.stdout)
        got = json.loads((tmp / "base" / "releases" / tree / "RELEASE").read_text())
        self.assertEqual((got["sha"], got["base"], got["overlays"]), (tree, "c" * 40, ["d" * 40]))
        self.assertIn("deployed_at", got)
        self.assertEqual(os.readlink(str(tmp / "base" / "releases" / "current")), tree)
        self.assertEqual(json.loads((tmp / "base" / "control" / "deploy.json").read_text())["current"], tree)
        # a directory whose name differs from its RELEASE id is refused
        bad = tmp / "prep" / ("cd" * 20)
        shutil.copytree(str(rel), str(bad))
        r = subprocess.run([cli, "deploy", "--from-dir", str(bad), "--skip-deps"], env=env, stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, universal_newlines=True)
        self.assertNotEqual(r.returncode, 0)


class StandbyTest(unittest.TestCase):
    def test_source_selection_matches_source_sh(self):
        sh = (LP.parents[1] / "ops" / "cloud-run" / "source.sh").read_text()
        for path in compose.SOURCE_PATHS:
            self.assertIn(path.split("/")[-1] if path.startswith("services/identity-api/") else path, sh, path)
        for path in compose.OCR_INPUTS:
            self.assertTrue(path.split("/")[-1] in sh, path)
        for ex in ("**/.env*", "**/*.key", "config/application.yml"):
            self.assertIn(ex, sh)

    def test_plan_is_build_only(self):
        import build_standby
        fake = {"tree": "a" * 40, "base": "b" * 40, "overlays": [{"commit": "c" * 40}]}
        p = build_standby.plan(fake, build_standby.SERVICES, {"rails": "sha256:" + "1" * 64, "identity": ""})
        self.assertEqual(p["deploys"], "none (build only)")
        flat = json.dumps(p)
        self.assertNotIn("run deploy", flat)
        self.assertNotIn("services update", flat)
        self.assertIn("_REVISION=" + "a" * 40, flat)
        self.assertIn("rails@sha256:" + "1" * 64, flat)
        self.assertIn("base-" + "b" * 12, flat)

    def test_dry_run_touches_nothing(self):
        r = subprocess.run([sys.executable, str(LP / "release" / "build_standby.py")], stdout=subprocess.PIPE,
                           stderr=subprocess.PIPE, universal_newlines=True, env=dict(os.environ, PATH="/nonexistent:/usr/bin:/bin"))
        if "commit" in r.stderr and "not a commit" in r.stderr:
            self.skipTest("commits not in this clone")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("DRY-RUN", r.stderr)
        self.assertEqual(json.loads(r.stdout)["mode"], "DRY-RUN")

    def test_verify_composite_logic(self):
        import standby_verify
        tree, other = "a" * 40, "b" * 40
        d_new, d_old = "sha256:" + "2" * 64, "sha256:" + "3" * 64

        class RV:
            SERVICES = ("rails", "identity")
            PROJECT = "p"

            def __init__(self, serving):
                self.serving = serving

            def live_state(self, kind, get):
                return {"service": kind, "revision": "r1", "settled": True, "traffic": 100, "digest": self.serving[kind]}

            def tag_digest(self, kind, commit, get):
                return d_new

            def tags_for_digest(self, kind, digest, get):
                return [tree] if digest == d_new else [other]

        rec = standby_verify.verify_composite(tree, None, RV({"rails": d_new, "identity": d_new}))
        self.assertEqual(rec["release"], tree)
        with self.assertRaises(RuntimeError) as cm:
            standby_verify.verify_composite(tree, None, RV({"rails": d_old, "identity": d_new}))
        self.assertIn("rails", str(cm.exception))
        with self.assertRaises(RuntimeError):
            standby_verify.verify_composite(tree, None, RV({"rails": d_new, "identity": d_new}), traffic=0)


if __name__ == "__main__":
    unittest.main()
