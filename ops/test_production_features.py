import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import production_features as pf  # noqa: E402

MANIFEST = pf.load()
LIVE_ENV = {"BILLIE_FEATURE_RECEIVABLES": "1", "BILLIE_FEATURE_ASK_BILLIE_GLOBAL": "1", "BILLIE_PRODUCTION_AI_LIVE": "1",
            "BILLIE_WEB_GOOGLE_VERIFIED": "1", "BILLIE_MODULE_SYNC": "1", "DATABASE_URL": None,
            "BILLIE_ADMIN_OWNER_IDS": "22aeef3a-184c-4609-80f8-01917b26d94a", "BILLIE_PUBLIC_REGISTRATION": "closed"}
IDENTITY_LIVE = [("billie-prod-identity-00014", {"REGISTRATION_ENABLED": "false", "TOKEN_HMAC_KEY": None})]
CLOSED = {"public_registration": "closed"}
ADMINS = ["22aeef3a-184c-4609-80f8-01917b26d94a"]
SIGN_IN = (302, "https://billieweather.com/users/sign_in")
ADMIN_REFUSED = {"/supportadmin": SIGN_IN, "/supportadmin/login-history": SIGN_IN, "/supportadmin/insight-metrics": SIGN_IN,
                 "/supportadmin/account-sync": SIGN_IN, "/demo-studio": (404, "")}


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


class AdministratorAccessTest(unittest.TestCase):
    def test_administrator_access_matches_the_reviewed_identities(self):
        sys.path.insert(0, str(Path(__file__).parent / "cloud-run"))
        import env_guard
        feature = next(f for f in MANIFEST["required"] if f["id"] == "administrator_access")
        reviewed = env_guard.admin_owner_ids("prod")
        self.assertEqual(feature["env"], {"BILLIE_ADMIN_OWNER_IDS": ",".join(reviewed)})
        self.assertEqual(feature["settings"], {"admin_owner_ids": reviewed})
        self.assertIn("BILLIE_ADMIN_OWNER_IDS", env_guard.protected())

    def test_a_revision_without_the_administrators_fails_acceptance(self):
        without = {k: v for k, v in LIVE_ENV.items() if k != "BILLIE_ADMIN_OWNER_IDS"}
        problems = pf.check_env(MANIFEST, {"rails": [("billie-prod-rails-00021-qj9", without)], "identity": IDENTITY_LIVE})
        self.assertEqual(problems, ["administrator_access: billie-prod-rails-00021-qj9 has BILLIE_ADMIN_OWNER_IDS=None, "
                                    "needs '22aeef3a-184c-4609-80f8-01917b26d94a'"])

    def test_a_settings_file_without_administrators_is_refused(self):
        rails = {"receivables": True, "ask_billie_global": True, "web_google_verified": True, **CLOSED}
        self.assertEqual(pf.check_settings(MANIFEST, {"rails": rails, "identity": CLOSED}),
                         ['administrator_access: settings rails.admin_owner_ids must be ["22aeef3a-184c-4609-80f8-01917b26d94a"]'])


class SettingsTest(unittest.TestCase):
    def test_missing_receivables_setting_is_refused(self):
        settings = {"rails": {"ask_billie_global": True, "web_google_verified": True, "admin_owner_ids": ADMINS, **CLOSED},
                    "identity": CLOSED}
        problems = pf.check_settings(MANIFEST, settings)
        self.assertEqual(problems, ["receivables_risk: settings rails.receivables must be true"])

    def test_complete_settings_pass_and_identity_only_deploy_is_not_judged(self):
        rails = {"receivables": True, "ask_billie_global": True, "web_google_verified": True, "admin_owner_ids": ADMINS, **CLOSED}
        self.assertEqual(pf.check_settings(MANIFEST, {"rails": rails, "identity": CLOSED}), [])
        self.assertEqual(pf.check_settings(MANIFEST, {"identity": CLOSED}), [])


class PublicRegistrationTest(unittest.TestCase):
    """Private beta (owner instruction 2026-12-05): both services must serve the closed switch."""

    def test_closed_registration_is_required_on_rails_and_identity(self):
        self.assertEqual(pf.registration_state(MANIFEST), "closed")
        sys.path.insert(0, str(Path(__file__).parent / "cloud-run"))
        import env_guard
        self.assertTrue({"BILLIE_PUBLIC_REGISTRATION", "REGISTRATION_ENABLED"} <= env_guard.protected())

    def test_a_revision_that_reopened_registration_fails_acceptance(self):
        reopened = dict(LIVE_ENV, BILLIE_PUBLIC_REGISTRATION="open")
        problems = pf.check_env(MANIFEST, {"rails": [("rails-00022", reopened)],
                                           "identity": [("identity-00014", {"REGISTRATION_ENABLED": "true"})]})
        self.assertEqual(problems, ["public_registration_closed: rails-00022 has BILLIE_PUBLIC_REGISTRATION='open', needs 'closed'",
                                    "public_registration_closed_identity: identity-00014 has REGISTRATION_ENABLED='true', needs 'false'"])

    def test_settings_without_the_switch_are_refused(self):
        rails = {"receivables": True, "ask_billie_global": True, "web_google_verified": True, "admin_owner_ids": ADMINS}
        self.assertEqual(pf.check_settings(MANIFEST, {"rails": rails, "identity": {}}),
                         ['public_registration_closed: settings rails.public_registration must be "closed"',
                          'public_registration_closed_identity: settings identity.public_registration must be "closed"'])

    def test_partial_or_altered_registration_configuration_is_refused(self):
        import copy
        only_rails = dict(MANIFEST, required=[f for f in MANIFEST["required"] if f["id"] != "public_registration_closed_identity"])
        with self.assertRaises(ValueError):
            pf.registration_state(only_rails)
        altered = copy.deepcopy(MANIFEST)
        next(f for f in altered["required"] if f["id"] == "public_registration_closed")["env"] = {"BILLIE_PUBLIC_REGISTRATION": "open"}
        with self.assertRaises(ValueError):
            pf.registration_state(altered)
        stray = copy.deepcopy(MANIFEST)
        stray["required"] = [f for f in stray["required"] if not f["id"].startswith("public_registration_closed")]
        stray["required"].append({"id": "x", "service": "identity", "env": {"REGISTRATION_ENABLED": "true"}, "settings": {}, "probes": []})
        with self.assertRaises(ValueError):
            pf.registration_state(stray)
        both = copy.deepcopy(MANIFEST)
        both["intentionally_off"].append({"env": "REGISTRATION_ENABLED", "reason": "x"})
        with self.assertRaises(ValueError):
            pf.registration_state(both)

    def test_registration_cli_fails_on_an_unverifiable_manifest(self):
        import tempfile
        bad = dict(MANIFEST, required=[f for f in MANIFEST["required"] if f["id"] != "public_registration_closed"])
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
            json.dump(bad, handle)
        self.assertEqual(pf.main(["registration", "--manifest", handle.name]), 1)
        self.assertEqual(pf.main(["registration"]), 0)
        Path(handle.name).unlink()

    def test_state_is_open_once_the_entries_are_removed(self):
        reopened = dict(MANIFEST, required=[f for f in MANIFEST["required"] if not f["id"].startswith("public_registration_closed")])
        self.assertEqual(pf.registration_state(reopened), "open")


class EnvTest(unittest.TestCase):
    def test_every_serving_revision_needs_the_flag(self):
        without = dict(LIVE_ENV)
        del without["BILLIE_FEATURE_RECEIVABLES"]
        problems = pf.check_env(MANIFEST, {"rails": [("rails-00016", without), ("rails-00017", LIVE_ENV)], "identity": IDENTITY_LIVE})
        self.assertEqual(len(problems), 1)
        self.assertIn("rails-00016 has BILLIE_FEATURE_RECEIVABLES=None", problems[0])
        self.assertEqual(pf.check_env(MANIFEST, {"rails": [("rails-00017", LIVE_ENV)], "identity": IDENTITY_LIVE}), [])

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
                     "/api/client/v1/finance/receivables": (404, ""), "/api/client/v1/module_preferences": (401, ""),
                     **ADMIN_REFUSED}
        problems, _ = pf.check_probes(MANIFEST, "https://api.billieweather.com", self.fetcher(responses))
        self.assertEqual(len(problems), 3)
        self.assertTrue(all("expected" in p for p in problems))

    def test_flag_on_passes(self):
        sign_in = (302, "https://billieweather.com/users/sign_in")
        responses = {"/app/receivables": sign_in, "/app/forecast/scenarios": sign_in,
                     "/api/client/v1/finance/receivables": (401, ""), "/api/client/v1/module_preferences": (401, ""),
                     **ADMIN_REFUSED}
        problems, passed = pf.check_probes(MANIFEST, "https://api.billieweather.com/", self.fetcher(responses))
        self.assertEqual(problems, [])
        self.assertEqual(len(passed), 9)

    def test_redirect_elsewhere_is_not_a_pass(self):
        responses = {"/app/receivables": (302, "https://billieweather.com/"), "/app/forecast/scenarios": (500, ""),
                     "/api/client/v1/finance/receivables": (200, ""), "/api/client/v1/module_preferences": (401, ""),
                     **ADMIN_REFUSED}
        problems, _ = pf.check_probes(MANIFEST, "https://api.billieweather.com", self.fetcher(responses))
        self.assertEqual(len(problems), 3)


class CliTest(unittest.TestCase):
    def test_settings_command(self):
        import tempfile
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
            json.dump({"rails": {"ask_billie_global": True, "web_google_verified": True}}, handle)
        self.assertEqual(pf.main(["settings", handle.name]), 1)
        Path(handle.name).write_text(json.dumps({"rails": {"receivables": True, "ask_billie_global": True, "web_google_verified": True,
                                                           "admin_owner_ids": ADMINS, **CLOSED}, "identity": CLOSED}))
        self.assertEqual(pf.main(["settings", handle.name]), 0)
        Path(handle.name).unlink()


if __name__ == "__main__":
    unittest.main()
