"""deploy_standby.py with gcloud faked: no network, no gcloud."""
import contextlib
import io
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "release"))
import deploy_standby as d  # noqa: E402

TREE = "9b45c25a46256dd71360fe55041376a236a6a8e2"
DIGEST = "sha256:" + "ab" * 32


class Fake:
    def __init__(self, deploy_results=None):
        self.calls, self.deploy_results = [], list(deploy_results or [])

    def __call__(self, cmd):
        self.calls.append(cmd)
        if cmd[:4] == ["gcloud", "artifacts", "docker", "images"]:
            return 0, DIGEST + "\n", ""
        if cmd[:3] == ["gcloud", "run", "deploy"] and self.deploy_results:
            return self.deploy_results.pop(0)
        return 0, "", ""

    def deploys(self):
        return [c for c in self.calls if c[:3] == ["gcloud", "run", "deploy"]]


def quiet(fn, *a, **k):
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        return fn(*a, **k)


class DeployStandby(unittest.TestCase):
    def test_dry_run_runs_no_deploy(self):
        f = Fake()
        self.assertEqual(quiet(d.main, ["--release", TREE], f), 0)
        self.assertEqual(f.deploys(), [])

    def test_execute_flags_and_digest(self):
        f = Fake()
        quiet(d.deploy, TREE, d.SERVICES, False, True, f)
        r = next(c for c in f.deploys() if c[3] == "billie-prod-rails")
        for x in ("--image=%s/rails@%s" % (d.REGISTRY, DIGEST), "--no-traffic", "--tag=standby", "--min-instances=0", "--no-cpu-boost",
                  "--cpu-throttling", "--cpu=8", "--memory=16Gi", "--max-instances=1", "--region=us-east5",
                  "--update-env-vars=BILLIE_STANDBY_ROLE=standby,WEB_CONCURRENCY=8"):
            self.assertIn(x, r)
        i = next(c for c in f.deploys() if c[3] == "billie-prod-identity")
        self.assertIn("--cpu=2", i)
        self.assertIn("--memory=4Gi", i)

    def test_target_spec_first(self):
        f = Fake()
        quiet(d.deploy, TREE, ("rails",), True, True, f)
        self.assertEqual(len(f.deploys()), 1)
        self.assertIn("--memory=32Gi", f.deploys()[0])
        self.assertIn("--max-instances=3", f.deploys()[0])

    def test_quota_fallback_logged(self):
        f = Fake([(1, "", "ERROR: requested 24000 allowed 20000 quota"), (0, "", "")])
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            res = d.deploy(TREE, ("rails",), True, True, f)
        self.assertEqual(res[0]["spec"], "documented")
        self.assertIn("--memory=16Gi", f.deploys()[1])
        self.assertIn("falling back", err.getvalue())

    def test_non_quota_error_does_not_fall_back(self):
        f = Fake([(1, "", "permission denied")])
        with self.assertRaises(RuntimeError):
            d.deploy(TREE, ("rails",), True, True, f)
        self.assertEqual(len(f.deploys()), 1)

    def test_missing_tag_stops(self):
        with self.assertRaises(RuntimeError):
            d.deploy(TREE, ("rails",), False, True, lambda c: (1, "", "not found"))

    def test_bad_release_id(self):
        with self.assertRaises(ValueError):
            d.deploy("abc", ("rails",), False, False, Fake())

    def test_promote_and_rollback(self):
        f = Fake()
        quiet(d.main, ["--promote", "--execute"], f)
        self.assertTrue(all("--to-latest" in c for c in f.calls) and len(f.calls) == 2)
        f = Fake()
        quiet(d.main, ["--rollback", "rails=billie-prod-rails-00029-xm8", "--execute"], f)
        self.assertIn("--to-revisions=billie-prod-rails-00029-xm8=100", f.calls[0])
        f = Fake()
        quiet(d.main, ["--promote"], f)
        self.assertEqual(f.calls, [])

    def test_modes_exclusive(self):
        with self.assertRaises(SystemExit):
            quiet(d.main, ["--promote", "--release", TREE], Fake())


if __name__ == "__main__":
    unittest.main()
