import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import production_features as pf  # noqa: E402

MANIFEST = pf.load()
LIVE_ENV = {"BILLIE_FEATURE_RECEIVABLES": "1", "BILLIE_FEATURE_ASK_BILLIE_GLOBAL": "1", "BILLIE_PRODUCTION_AI_LIVE": "1",
            "BILLIE_WEB_GOOGLE_VERIFIED": "1", "BILLIE_MODULE_SYNC": "1", "DATABASE_URL": None}


class ManifestTest(unittest.TestCase):
    def test_receivables_is_required_in_production(self):
        feature = next(f for f in MANIFEST["required"] if f["id"] == "receivables_risk")
        self.assertEqual(feature["env"], {"BILLIE_FEATURE_RECEIVABLES": "1"})
        self.assertEqual(feature["settings"], {"receivables": True})
        paths = {p["path"] for p in feature["probes"]}
        self.assertTrue({"/app/receivables", "/app/forecast/scenarios", "/api/client/v1/finance/receivables"} <= paths)

    def test_required_and_intentionally_off_do_not_overlap(self):
        required = {k for f in MANIFEST["required"] for k in f["env"]}
        off = {row["env"] for row in MANIFEST["intentionally_off"]}
        self.assertFalse(required & off)
        self.assertTrue(all(row["reason"] for row in MANIFEST["intentionally_off"]))


class SettingsTest(unittest.TestCase):
    def test_missing_receivables_setting_is_refused(self):
        settings = {"rails": {"ask_billie_global": True, "web_google_verified": True}, "identity": {}}
        problems = pf.check_settings(MANIFEST, settings)
        self.assertEqual(problems, ["receivables_risk: settings rails.receivables must be true"])

    def test_complete_settings_pass_and_identity_only_deploy_is_not_judged(self):
        rails = {"receivables": True, "ask_billie_global": True, "web_google_verified": True}
        self.assertEqual(pf.check_settings(MANIFEST, {"rails": rails, "identity": {}}), [])
        self.assertEqual(pf.check_settings(MANIFEST, {"identity": {}}), [])


class EnvTest(unittest.TestCase):
    def test_every_serving_revision_needs_the_flag(self):
        without = dict(LIVE_ENV)
        del without["BILLIE_FEATURE_RECEIVABLES"]
        problems = pf.check_env(MANIFEST, {"rails": [("rails-00016", without), ("rails-00017", LIVE_ENV)]})
        self.assertEqual(len(problems), 1)
        self.assertIn("rails-00016 has BILLIE_FEATURE_RECEIVABLES=None", problems[0])
        self.assertEqual(pf.check_env(MANIFEST, {"rails": [("rails-00017", LIVE_ENV)]}), [])

    def test_no_serving_revision_is_a_failure(self):
        self.assertTrue(pf.check_env(MANIFEST, {"rails": []}))

    def test_live_revisions_reads_only_revisions_with_traffic(self):
        calls = []

        def gcloud(*args):
            calls.append(args)
            if args[1] == "services":
                return {"status": {"traffic": [{"revisionName": "r-new", "percent": 100}, {"revisionName": "r-old", "percent": 0}]}}
            return {"spec": {"containers": [{"env": [{"name": "BILLIE_FEATURE_RECEIVABLES", "value": "1"},
                                                     {"name": "DATABASE_URL", "valueFrom": {"secretKeyRef": {}}}]}]}}

        result = pf.live_revisions(["rails"], gcloud=gcloud)
        self.assertEqual(result, {"rails": [("r-new", {"BILLIE_FEATURE_RECEIVABLES": "1", "DATABASE_URL": None})]})
        self.assertEqual([c[1] for c in calls], ["services", "revisions"])


class ProbeTest(unittest.TestCase):
    def fetcher(self, responses):
        return lambda url: responses[url.split(".com", 1)[1]]

    def test_flag_off_404_fails(self):
        responses = {"/app/receivables": (404, ""), "/app/forecast/scenarios": (404, ""),
                     "/api/client/v1/finance/receivables": (404, ""), "/api/client/v1/module_preferences": (401, "")}
        problems, _ = pf.check_probes(MANIFEST, "https://api.billieweather.com", self.fetcher(responses))
        self.assertEqual(len(problems), 3)
        self.assertTrue(all("expected" in p for p in problems))

    def test_flag_on_passes(self):
        sign_in = (302, "https://billieweather.com/users/sign_in")
        responses = {"/app/receivables": sign_in, "/app/forecast/scenarios": sign_in,
                     "/api/client/v1/finance/receivables": (401, ""), "/api/client/v1/module_preferences": (401, "")}
        problems, passed = pf.check_probes(MANIFEST, "https://api.billieweather.com/", self.fetcher(responses))
        self.assertEqual(problems, [])
        self.assertEqual(len(passed), 4)

    def test_redirect_elsewhere_is_not_a_pass(self):
        responses = {"/app/receivables": (302, "https://billieweather.com/"), "/app/forecast/scenarios": (500, ""),
                     "/api/client/v1/finance/receivables": (200, ""), "/api/client/v1/module_preferences": (401, "")}
        problems, _ = pf.check_probes(MANIFEST, "https://api.billieweather.com", self.fetcher(responses))
        self.assertEqual(len(problems), 3)


class CliTest(unittest.TestCase):
    def test_settings_command(self):
        import tempfile
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
            json.dump({"rails": {"ask_billie_global": True, "web_google_verified": True}}, handle)
        self.assertEqual(pf.main(["settings", handle.name]), 1)
        Path(handle.name).write_text(json.dumps({"rails": {"receivables": True, "ask_billie_global": True, "web_google_verified": True}}))
        self.assertEqual(pf.main(["settings", handle.name]), 0)
        Path(handle.name).unlink()


if __name__ == "__main__":
    unittest.main()
