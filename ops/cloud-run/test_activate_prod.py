"""activate_prod.py settings: each BAIE layer is bound only with its own key, model and limits (no live calls)."""
import json
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

import activate_prod


def run_settings(present, **extra):
    args = types.SimpleNamespace(s3_limits="60,1000,100000,0", s2_model=None, s2_limits=None, s1_model="gemini-decision-1",
                                 s1_limits=None, google_project="billie-ai-project", enable_ask_billie_global=False,
                                 enable_receivables=False, enable_web_google=False)
    for key, value in extra.items():
        setattr(args, key, value)
    out = Path(tempfile.mkdtemp()) / "settings.json"
    args.out = str(out)
    reports = []
    with mock.patch.object(activate_prod, "latest_enabled", lambda secret: 1 if secret in present else None), \
         mock.patch.object(activate_prod, "secret_value", lambda secret, version: "gemini-3.6-flash"), \
         mock.patch.object(activate_prod, "report", lambda *a: reports.append(a)):
        activate_prod.settings(args)
    settings = json.loads(out.read_text())
    assert settings["rails"]["production_ai_live"] is not getattr(args, "disable_production_ai", False)
    assert settings["rails"].get("receivables", False) is args.enable_receivables
    assert "receivables" not in settings["identity"]
    if args.enable_ask_billie_global:
        assert settings["rails"]["ask_billie_global"] is True
    else:
        assert "ask_billie_global" not in settings["rails"]
    assert "ask_billie_global" not in settings["identity"]
    return settings["rails"]["baie_layers"], reports


ALL = set(activate_prod.RAILS_VERSIONS.values()) | set(activate_prod.IDENTITY_VERSIONS.values()) | {"billie-prod-gemini-model"}


class SettingsTest(unittest.TestCase):
    def test_ask_billie_is_opt_in_for_production_rails(self):
        run_settings(ALL, enable_ask_billie_global=True)

    def test_receivables_is_opt_in_for_production_rails(self):
        run_settings(ALL, enable_receivables=True)

    def test_public_registration_is_closed_by_default_on_both_services_and_reversible(self):
        def written(**extra):
            args = types.SimpleNamespace(s3_limits="0,0,0,0", s2_model=None, s2_limits=None, s1_model="gemini-decision-1",
                                         s1_limits=None, google_project=None, enable_ask_billie_global=False,
                                         enable_receivables=False, enable_web_google=False, **extra)
            args.out = str(Path(tempfile.mkdtemp()) / "settings.json")
            with mock.patch.object(activate_prod, "latest_enabled", lambda secret: 1), \
                 mock.patch.object(activate_prod, "secret_value", lambda secret, version: "gemini-3.6-flash"), \
                 mock.patch.object(activate_prod, "report", lambda *a: None):
                activate_prod.settings(args)
            return json.loads(Path(args.out).read_text())
        default = written()
        self.assertEqual((default["rails"]["public_registration"], default["identity"]["public_registration"]), ("closed", "closed"))
        reopened = written(public_registration="open")
        self.assertEqual((reopened["rails"]["public_registration"], reopened["identity"]["public_registration"]), ("open", "open"))

    def test_settings_always_carry_the_reviewed_administrators(self):
        uid = "22aeef3a-184c-4609-80f8-01917b26d94a"
        with mock.patch.object(activate_prod, "latest_enabled", lambda secret: 1), \
             mock.patch.object(activate_prod, "secret_value", lambda secret, version: "gemini-3.6-flash"), \
             mock.patch.object(activate_prod, "report", lambda *a: None):
            def write(**extra):
                args = types.SimpleNamespace(s3_limits="0,0,0,0", s2_model=None, s2_limits=None, s1_model="gemini-decision-1",
                                             s1_limits=None, google_project=None, enable_ask_billie_global=False,
                                             enable_receivables=False, enable_web_google=False, **extra)
                args.out = str(Path(tempfile.mkdtemp()) / "settings.json")
                activate_prod.settings(args)
                return json.loads(Path(args.out).read_text())
            self.assertEqual(write()["rails"]["admin_owner_ids"], [uid])
            self.assertEqual(write(admin_owner_id=[uid.upper()])["rails"]["admin_owner_ids"], [uid])
            self.assertNotIn("admin_owner_ids", write()["identity"])
            with self.assertRaises(SystemExit):
                write(admin_owner_id=["67666bac-887e-4be1-87f1-aa2b582092a9"])  # a Development identity
            self.assertEqual(write(remove_env=["rails:OLD_SWITCH=owner instruction 2026-12-06"])["rails"]["remove_env"],
                             {"OLD_SWITCH": "owner instruction 2026-12-06"})
            for bad in ("rails:BILLIE_ADMIN_OWNER_IDS=owner", "web:OLD=ref", "rails:OLD_SWITCH"):
                with self.assertRaises(SystemExit):
                    write(remove_env=[bad])

    def test_google_sign_in_secrets_are_audited_and_bound_per_service(self):
        rails, identity = activate_prod.RAILS_SA, activate_prod.IDENTITY_SA
        self.assertEqual(activate_prod.SECRETS["billie-prod-google-oauth-client-id"], ({rails, identity}, True))
        self.assertEqual(activate_prod.SECRETS["billie-prod-identity-google-assertion-key"], ({identity}, False))
        self.assertEqual(activate_prod.SECRETS["billie-prod-rails-identity-assertion-public-key"], ({rails}, False))
        self.assertNotIn("GOOGLE_ASSERTION_PRIVATE_KEY", activate_prod.RAILS_VERSIONS)
        self.assertNotIn("BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY", activate_prod.IDENTITY_VERSIONS)
        bound = set(activate_prod.RAILS_VERSIONS.values()) | set(activate_prod.IDENTITY_VERSIONS.values())
        self.assertTrue({s for s in activate_prod.SECRETS if "google" in s} <= bound)
        self.assertFalse(any(s.startswith("billie-dev-") for s in bound))

    def test_s1_is_a_required_reviewed_gemini_secret_for_rails_only(self):
        self.assertEqual(activate_prod.SECRETS["billie-prod-baie-s1-gemini-api-key"], ({activate_prod.RAILS_SA}, True))
        self.assertFalse(any("jev" in name or "typesafe" in name for name in activate_prod.SECRETS))

    def test_s1_binds_gemini_decision_with_its_own_limits(self):
        layers, _ = run_settings(ALL | {"billie-prod-baie-s1-gemini-api-key"}, s1_limits="30,500,100000,0",
                                 s2_model="gemini-3.1-flash-lite", s2_limits="60,800,80000,0")
        self.assertIn("S1,decision,gemini-decision-1,billie-ai-project,30,500,100000,0", layers)
        self.assertIn("S2,flash-lite,gemini-3.1-flash-lite,billie-ai-project,60,800,80000,0", layers)
        self.assertTrue(any(layer.startswith("S3,flash,gemini-3.6-flash,") for layer in layers))

    def test_s1_is_left_unbound_without_its_limits_rather_than_borrowing_another_layer(self):
        layers, reports = run_settings(ALL | {"billie-prod-baie-s1-gemini-api-key"})
        self.assertFalse(any(layer.startswith("S1,") for layer in layers))
        self.assertIn(("PASS", "Gemini S1 layer"), [r[:2] for r in reports])

    def test_limits_are_optional_and_production_ai_is_on_by_default(self):
        layers, _ = run_settings(ALL, s3_limits=None)
        self.assertEqual(["S3,flash,gemini-3.6-flash,billie-ai-project,0,0,0,0"], layers)

    def test_s1_limits_without_a_key_version_refuse_to_write_settings(self):
        with self.assertRaises(SystemExit) as refused:
            run_settings(ALL, s1_limits="30,500,0,250000")
        self.assertIn("billie-prod-baie-s1-gemini-api-key", str(refused.exception))


class S1BindingTest(unittest.TestCase):
    def test_s1_mounts_its_own_gemini_secret_and_registry(self):
        import baie_layers
        template = {"containers": [{"env": []}]}
        baie_layers.attach(template, "prod", ["S1,decision,gemini-decision-1,,30,500,100000,1"], allowed=("S1", "S2", "S3"))
        secrets = [v["secret"]["secret"] for v in template["volumes"]]
        self.assertEqual(["billie-prod-baie-s1-gemini-api-key", "billie-prod-baie-key-registry"], secrets)
        names = {e["name"]: e["value"] for e in template["containers"][0]["env"]}
        self.assertEqual("/secrets/baie-s1/key", names["BILLIE_PRODUCTION_BAIE_S1_GEMINI_API_KEY_FILE"])
        self.assertEqual("gemini-decision-1", names["BILLIE_PRODUCTION_BAIE_S1_MODEL"])
        with self.assertRaises(ValueError):
            baie_layers.attach({"containers": [{"env": []}]}, "prod", ["S1,jev,jev-latest,,30,500,1,1"], allowed=("S1",))

    def test_the_verifier_accepts_only_decision_models_for_s1(self):
        import verify_gemini
        self.assertTrue(verify_gemini.model_family_ok("S1", "gemini-decision-1"))
        for model in ("gemini-3.1-flash-lite", "gemini-3.6-flash", "jev-latest"):
            self.assertFalse(verify_gemini.model_family_ok("S1", model), model)
        self.assertFalse(verify_gemini.model_family_ok("S2", "gemini-decision-1"))

    def test_the_six_independent_key_slots(self):
        import baie_distinct
        self.assertEqual(6, len(set(baie_distinct.KEYS)))
        self.assertTrue(all("gemini" in name and "jev" not in name for name in baie_distinct.KEYS))


if __name__ == "__main__":
    unittest.main()


class MailDeliverySettingTest(unittest.TestCase):
    def written(self, **extra):
        args = types.SimpleNamespace(s3_limits="0,0,0,0", s2_model=None, s2_limits=None, s1_model="gemini-decision-1",
                                     s1_limits=None, google_project=None, enable_ask_billie_global=False,
                                     enable_receivables=False, enable_web_google=False, **extra)
        args.out = str(Path(tempfile.mkdtemp()) / "settings.json")
        with mock.patch.object(activate_prod, "latest_enabled", lambda secret: 1), \
             mock.patch.object(activate_prod, "secret_value", lambda secret, version: "gemini-3.6-flash"), \
             mock.patch.object(activate_prod, "report", lambda *a: None):
            activate_prod.settings(args)
        return json.loads(Path(args.out).read_text())

    def test_default_off_rails_only_and_reversible(self):
        default = self.written()
        self.assertNotIn("mail_delivery", default["rails"])
        suspended = self.written(mail_delivery="suspended")
        self.assertEqual(suspended["rails"]["mail_delivery"], "suspended")
        self.assertNotIn("mail_delivery", suspended["identity"])
        self.assertEqual(self.written(mail_delivery="postmark")["rails"]["mail_delivery"], "postmark")
