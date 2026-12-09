"""Offline checks of the rendered Cloud Run bodies: run with `python -m pytest ops/cloud-run/test_service.py`."""
import argparse
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
from service import manifest  # noqa: E402
import deploy_prod  # noqa: E402

DIGEST = "sha256:" + "a" * 64
RAILS_PROD = {"DATABASE_URL": 1, "BILLIE_SECRET_KEY_BASE": 1, "POSTMARK_API_TOKEN": 1, "MAIL_FROM": 1,
              "AI_CREDENTIALS_PRIMARY_KEY": 1, "AI_CREDENTIALS_DETERMINISTIC_KEY": 1,
              "AI_CREDENTIALS_KEY_DERIVATION_SALT": 1}
IDENTITY_PROD = {"DATABASE_URL": 1, "TOKEN_HMAC_KEY": 1, "POSTMARK_API_TOKEN": 1, "MAIL_FROM": 1}


def render(environment, service, versions, origin=None, **extra):
    args = argparse.Namespace(environment=environment, service=service, digest=DIGEST, origin=origin,
                              secret_version=[f"{k}={v}" for k, v in versions.items()], **extra)
    return manifest(args)


def env(body):
    return {e["name"]: e.get("value", "<secret>") for e in body["template"]["containers"][0]["env"]}


def test_production_rails_level3_shares_state_in_postgresql_and_scales_to_zero():
    body = render("prod", "rails", RAILS_PROD, "https://billie-prod-rails-575127624994.us-east5.run.app")
    assert body["scaling"] == {"minInstanceCount": 0, "maxInstanceCount": 1}
    assert body["template"]["containers"][0]["resources"]["limits"] == {"cpu": "8", "memory": "16Gi"}
    assert body["template"]["maxInstanceRequestConcurrency"] == 40
    assert body["template"]["executionEnvironment"] == "EXECUTION_ENVIRONMENT_GEN2"
    assert body["template"]["containers"][0]["resources"]["startupCpuBoost"] is False
    # four five-thread Puma workers serve the twenty concurrent requests; each process has a five-connection pool
    assert (env(body)["WEB_CONCURRENCY"], env(body)["RAILS_MAX_THREADS"]) == ("8", "5")
    assert env(body)["BILLIE_SHARED_STATE"] == "postgresql"
    assert "REDIS_URL" not in env(body)
    assert body["template"]["containers"][0]["resources"]["cpuIdle"] is True  # request-based billing
    assert body["invokerIamDisabled"] is False


def test_development_scales_to_zero_and_keeps_process_local_state():
    body = render("dev", "rails", {"DATABASE_URL": 1, "BILLIE_SECRET_KEY_BASE": 1})
    assert body["scaling"] == {"minInstanceCount": 0, "maxInstanceCount": 1}
    assert "BILLIE_SHARED_STATE" not in env(body)
    assert env(body)["WEB_CONCURRENCY"] == "0"
    assert body["template"]["containers"][0]["resources"]["limits"] == {"cpu": "1", "memory": "2Gi"}
    shared = render("dev", "rails", {"DATABASE_URL": 1, "BILLIE_SECRET_KEY_BASE": 1}, shared_state=True)
    assert env(shared)["BILLIE_SHARED_STATE"] == "postgresql" and shared["scaling"]["maxInstanceCount"] == 3


def test_production_identity_uses_the_shared_limiter_and_may_scale_out():
    body = render("prod", "identity", IDENTITY_PROD, "https://billie-prod-identity-575127624994.us-east5.run.app")
    assert env(body)["RATE_LIMIT_STORE"] == "postgres"
    assert body["scaling"] == {"minInstanceCount": 0, "maxInstanceCount": 1}
    assert body["template"]["containers"][0]["resources"]["limits"] == {"cpu": "2", "memory": "4Gi"}
    assert body["template"]["maxInstanceRequestConcurrency"] == 10  # 2 workers x 3-connection pool
    assert body["template"]["containers"][0]["resources"]["startupCpuBoost"] is False
    assert env(body)["UVICORN_WORKERS"] == "2"
    assert env(body)["DB_POOL_MAX"] == "3"
    dev = render("dev", "identity", {"DATABASE_URL": 1, "TOKEN_HMAC_KEY": 1})
    assert env(dev)["RATE_LIMIT_STORE"] == "memory" and dev["scaling"]["maxInstanceCount"] == 1


def test_custom_domains_require_the_origin_guard_secret_and_pin_the_host():
    with pytest.raises(ValueError, match="BILLIE_ORIGIN_AUTH_SECRET"):
        render("prod", "rails", RAILS_PROD, "https://api.billieweather.com")
    body = render("prod", "rails", dict(RAILS_PROD, BILLIE_ORIGIN_AUTH_SECRET=2), "https://api.billieweather.com")
    values = env(body)
    assert values["BILLIE_PUBLIC_HOSTS"] == "api.billieweather.com"
    assert values["BASE_URL"] == "https://api.billieweather.com"
    refs = {e["name"]: e["valueSource"]["secretKeyRef"] for e in body["template"]["containers"][0]["env"] if "valueSource" in e}
    assert refs["BILLIE_ORIGIN_AUTH_SECRET"] == {"secret": "billie-prod-origin-auth-secret", "version": "2"}


def test_secrets_are_numbered_references_never_values():
    body = render("prod", "rails", RAILS_PROD, "https://billie-prod-rails-575127624994.us-east5.run.app")
    for entry in body["template"]["containers"][0]["env"]:
        if "valueSource" in entry:
            assert entry["valueSource"]["secretKeyRef"]["version"].isdigit()
            assert "value" not in entry
    with pytest.raises(ValueError):
        render("prod", "rails", dict(RAILS_PROD, MAIL_FROM="latest"), "https://billie-prod-rails-575127624994.us-east5.run.app")


def test_deploy_configs_attach_baie_tiers_and_public_origins():
    prefix = "us-east5-docker.pkg.dev/billieweather/billie-images/"
    settings = {
        "rails": {"origin": "https://api.billieweather.com",
                  "secret_versions": dict(RAILS_PROD, BILLIE_ORIGIN_AUTH_SECRET=1),
                  "baie_layers": ["S3,flash,gemini-3.8-flash,,60,10000,5000000,20000000"],
                  "admin_owner_ids": ["22aeef3a-184c-4609-80f8-01917b26d94a"]},
        "identity": {"origin": "https://id.billieweather.com",
                     "secret_versions": dict(IDENTITY_PROD, BILLIE_ORIGIN_AUTH_SECRET=1)},
    }
    images = {"rails": prefix + "rails@" + DIGEST, "identity": prefix + "identity@" + DIGEST}
    bodies = deploy_prod.configs(settings, images)
    rails = bodies["billie-prod-rails"]
    mounts = {v["name"]: v["secret"]["secret"] for v in rails["template"]["volumes"] if "secret" in v}
    assert mounts == {"baie-s3": "billie-prod-baie-s3-gemini-api-key", "baie-key-registry": "billie-prod-baie-key-registry"}
    assert env(rails)["BILLIE_PRODUCTION_BAIE_S3_MODEL"] == "gemini-3.8-flash"
    identity = env(bodies["billie-prod-identity"])
    assert identity["CORS_ALLOWED_ORIGINS"].endswith(",https://api.billieweather.com")
    assert identity["BILLIE_PUBLIC_HOSTS"] == "id.billieweather.com"
    flag = "BILLIE_FEATURE_ASK_BILLIE_GLOBAL"
    assert flag not in env(rails) and flag not in identity
    with pytest.raises(ValueError, match="approved policies"):
        deploy_prod.configs(dict(settings, rails=dict(settings["rails"], web_google_verified=True)), images)
    assert "BILLIE_FEATURE_RECEIVABLES" not in env(rails)
    enabled = dict(settings, rails=dict(settings["rails"], ask_billie_global=True, receivables=True))
    candidate = deploy_prod.configs(enabled, images)
    assert env(candidate["billie-prod-rails"])[flag] == "1"
    assert flag not in env(candidate["billie-prod-identity"])
    assert env(candidate["billie-prod-rails"])["BILLIE_FEATURE_RECEIVABLES"] == "1"
    assert "BILLIE_FEATURE_RECEIVABLES" not in env(candidate["billie-prod-identity"])
    assert candidate["billie-prod-rails"]["template"]["labels"] != rails["template"]["labels"]
    with pytest.raises(ValueError, match="BAIE S3 Gemini"):
        deploy_prod.configs(dict(enabled, rails=dict(enabled["rails"], baie_layers=[])), images)
    with pytest.raises(ValueError, match="origin"):
        deploy_prod.configs(dict(settings, rails=dict(settings["rails"], origin="https://billieweather.com")),
                            images)


GOOGLE_RAILS = {"GOOGLE_CLIENT_ID": 1, "GOOGLE_CLIENT_SECRET": 1, "BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY": 1}
GOOGLE_IDENTITY = {"GOOGLE_CLIENT_ID": 1, "GOOGLE_CLIENT_SECRET": 1, "GOOGLE_ASSERTION_PRIVATE_KEY": 1}


def refs(body):
    return {e["name"]: e["valueSource"]["secretKeyRef"]["secret"]
            for e in body["template"]["containers"][0]["env"] if "valueSource" in e}


def test_google_sign_in_binds_one_client_per_environment_and_the_matching_assertion_key():
    dev_rails = refs(render("dev", "rails", {"DATABASE_URL": 1, "BILLIE_SECRET_KEY_BASE": 1, **GOOGLE_RAILS}))
    assert dev_rails["GOOGLE_CLIENT_ID"] == "billie-dev-google-oauth-client-id"
    assert dev_rails["GOOGLE_CLIENT_SECRET"] == "billie-dev-google-oauth-client-secret"
    assert dev_rails["BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY"] == "billie-dev-rails-identity-assertion-public-key"
    prod_identity = refs(render("prod", "identity", {**IDENTITY_PROD, **GOOGLE_IDENTITY},
                                "https://billie-prod-identity-575127624994.us-east5.run.app"))
    assert prod_identity["GOOGLE_CLIENT_ID"] == "billie-prod-google-oauth-client-id"
    assert prod_identity["GOOGLE_ASSERTION_PRIVATE_KEY"] == "billie-prod-identity-google-assertion-key"
    assert "BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY" not in prod_identity
    assert all(name.startswith("billie-prod-") for name in prod_identity.values())


def test_google_sign_in_bindings_are_all_or_nothing():
    with pytest.raises(ValueError, match="GOOGLE_CLIENT_SECRET"):
        render("dev", "rails", {"DATABASE_URL": 1, "BILLIE_SECRET_KEY_BASE": 1, "GOOGLE_CLIENT_ID": 1})
    with pytest.raises(ValueError, match="BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY"):
        render("dev", "rails", {"DATABASE_URL": 1, "BILLIE_SECRET_KEY_BASE": 1,
                                "GOOGLE_CLIENT_ID": 1, "GOOGLE_CLIENT_SECRET": 1})
    without = refs(render("dev", "identity", {"DATABASE_URL": 1, "TOKEN_HMAC_KEY": 1}))
    assert not any(name.startswith("GOOGLE_") for name in without)


def test_web_policy_is_read_from_pinned_release(monkeypatch, tmp_path):
    commit = "a" * 40
    files = {}

    def git(args, cwd):
        assert cwd == tmp_path
        if args[1] == "ls-tree":
            assert args[3] == commit
            return args[-1].encode() if args[-1] in files else b""
        revision, filename = args[-1].split(":")
        assert args[1] == "show" and revision == commit
        return files[filename]

    monkeypatch.setattr(deploy_prod.subprocess, "check_output", git)
    assert deploy_prod.approved_web_policy(tmp_path, commit) is None
    files.update({"site/legal-approved.json": b'{"approved":true}', "docs/legal/TERMS_OF_SERVICE.md": b"Terms",
                  "docs/legal/PRIVACY_POLICY.md": b"[OWNER: date]"})
    with pytest.raises(ValueError, match="draft"):
        deploy_prod.approved_web_policy(tmp_path, commit)
    files["docs/legal/PRIVACY_POLICY.md"] = b"Policy"
    version = deploy_prod.approved_web_policy(tmp_path, commit)
    assert len(version) == 64
    files["docs/legal/PRIVACY_POLICY.md"] = b"Updated policy"
    assert deploy_prod.approved_web_policy(tmp_path, commit) != version


ID_ORIGIN = "https://billie-prod-identity-575127624994.us-east5.run.app"


def test_production_identity_keeps_public_registration_open_explicitly_unless_closed():
    assert env(render("prod", "identity", IDENTITY_PROD, ID_ORIGIN))["REGISTRATION_ENABLED"] == "true"
    assert env(render("prod", "identity", IDENTITY_PROD, ID_ORIGIN, registration_closed=True))["REGISTRATION_ENABLED"] == "false"
    production = env(render("prod", "identity", IDENTITY_PROD, ID_ORIGIN))
    assert production["EMAIL_VERIFICATION_REQUIRED"] == "true" and production["MAIL_DELIVERY"] == "postmark"  # controls unchanged
    assert "REGISTRATION_ENABLED" not in env(render("prod", "rails", RAILS_PROD, "https://billie-prod-rails-575127624994.us-east5.run.app"))
