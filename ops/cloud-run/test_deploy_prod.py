"""Production AI switch in the Cloud Run deploy settings (Ask Billie, docs/architecture/ask-billie-global.md)."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import deploy_prod  # noqa: E402
import env_guard  # noqa: E402
from test_service import DIGEST, IDENTITY_PROD, RAILS_PROD, env  # noqa: E402

PREFIX = "us-east5-docker.pkg.dev/billieweather/billie-images/"
IMAGES = {"rails": PREFIX + "rails@" + DIGEST, "identity": PREFIX + "identity@" + DIGEST}


ADMIN = "22aeef3a-184c-4609-80f8-01917b26d94a"  # ops/cloud-run/admin_identities.json "prod"


def settings(**rails):
    return {
        "rails": {"origin": "https://api.billieweather.com", "secret_versions": dict(RAILS_PROD, BILLIE_ORIGIN_AUTH_SECRET=1),
                  "baie_layers": ["S3,flash,gemini-3.8-flash,,60,10000,5000000,20000000"],
                  "admin_owner_ids": [ADMIN], **rails},
        "identity": {"origin": "https://id.billieweather.com", "secret_versions": dict(IDENTITY_PROD, BILLIE_ORIGIN_AUTH_SECRET=1)},
    }


def test_production_ai_is_on_by_default_and_the_settings_can_switch_it_off():
    default = deploy_prod.configs(settings(), IMAGES)
    assert env(default["billie-prod-rails"])["BILLIE_PRODUCTION_AI_LIVE"] == "1"
    assert "BILLIE_PRODUCTION_AI_LIVE" not in env(default["billie-prod-identity"])
    closed = deploy_prod.configs(settings(production_ai_live=False), IMAGES)
    assert env(closed["billie-prod-rails"])["BILLIE_PRODUCTION_AI_LIVE"] == "0"
    assert closed["billie-prod-rails"]["template"]["labels"] != default["billie-prod-rails"]["template"]["labels"]


def test_layers_without_limits_mean_no_limit():
    rails = env(deploy_prod.configs(settings(baie_layers=["S3,flash,gemini-3.8-flash,"]), IMAGES)["billie-prod-rails"])
    assert rails["BILLIE_PRODUCTION_BAIE_S3_REQUESTS_PER_MINUTE"] == "0"
    assert rails["BILLIE_PRODUCTION_BAIE_S3_MONTHLY_COST_MICROS"] == "0"


def test_production_ai_has_no_layer_prerequisite_and_must_be_a_boolean():
    without_layers = deploy_prod.configs(settings(production_ai_live=True, baie_layers=[]), IMAGES)
    assert env(without_layers["billie-prod-rails"])["BILLIE_PRODUCTION_AI_LIVE"] == "1"
    with pytest.raises(ValueError, match="boolean"):
        deploy_prod.configs(settings(production_ai_live="yes"), IMAGES)


def test_public_services_with_the_origin_guard_can_be_redeployed():
    rails = deploy_prod.configs(settings(), IMAGES)["billie-prod-rails"]
    existing = {"labels": {"environment": "production"}}
    public = {"bindings": [{"role": "roles/run.invoker", "members": ["allUsers"]}]}
    assert deploy_prod.policy_allowed(existing, {"bindings": []}, rails)
    assert deploy_prod.policy_allowed(existing, public, rails)
    unguarded = {"template": {"containers": [{"env": []}]}}
    assert not deploy_prod.policy_allowed(existing, public, unguarded)
    assert not deploy_prod.policy_allowed(existing, public, rails, private_service="rails")
    assert not deploy_prod.policy_allowed(existing, {"bindings": [{"role": "roles/run.invoker", "members": ["allAuthenticatedUsers"]}]}, rails)
    assert not deploy_prod.policy_allowed({"labels": {"environment": "development"}}, {"bindings": []}, rails)


def test_a_pinned_traffic_split_is_not_reported_as_deployed():
    base = "projects/p/locations/l/services/s/revisions/"
    latest = {"latestReadyRevision": base + "rails-00008"}
    assert deploy_prod.serves_latest(dict(latest, trafficStatuses=[{"type": "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST", "percent": 100}]))
    assert deploy_prod.serves_latest(dict(latest, trafficStatuses=[{"revision": "rails-00008", "percent": 100}]))
    assert not deploy_prod.serves_latest(dict(latest, trafficStatuses=[{"revision": "rails-00006", "percent": 100}]))
    assert not deploy_prod.serves_latest(dict(latest, trafficStatuses=[{"revision": "rails-00008", "percent": 50},
                                                                      {"revision": "rails-00006", "percent": 50}]))



def test_public_production_rails_must_carry_the_reviewed_administrators():
    # 2026-12-04: a deploy rebuilt the environment without BILLIE_ADMIN_OWNER_IDS (set by hand on 2026-12-01) and every
    # admin page answered 404 (docs/audits/ADMIN_DEMO_STUDIO_REGRESSION_AUDIT.md).
    bodies = deploy_prod.configs(settings(), IMAGES)
    assert env(bodies["billie-prod-rails"])["BILLIE_ADMIN_OWNER_IDS"] == ADMIN
    assert "BILLIE_ADMIN_OWNER_IDS" not in env(bodies["billie-prod-identity"])
    assert "_remove_env" in bodies["billie-prod-rails"]  # deploy() pops it before calling Cloud Run
    for missing in ([], ["5407ab4f-33c2-4c12-980b-f1566c554b29"]):  # none, or a Development identity
        with pytest.raises(ValueError, match="admin_identities.json"):
            deploy_prod.configs(settings(admin_owner_ids=missing), IMAGES)
    for bad in (["admin@billieweather.com"], ["9"], [ADMIN.upper()], [None], ADMIN, [ADMIN, ADMIN]):
        with pytest.raises(ValueError, match="admin_owner_ids"):
            deploy_prod.configs(settings(admin_owner_ids=bad), IMAGES)


def live_with(body, *extra):
    names = [entry["name"] for entry in body["template"]["containers"][0]["env"]]
    return {"template": {"containers": [{"env": [{"name": n, "value": "x"} for n in [*names, *extra]]}]}}


def test_a_deploy_refuses_to_drop_live_configuration_unless_the_removal_is_authorized():
    body = deploy_prod.configs(settings(), IMAGES)["billie-prod-rails"]
    assert env_guard.check_drops("rails", live_with(body), body, {}) == []
    with pytest.raises(RuntimeError, match="OLD_SWITCH"):
        env_guard.check_drops("rails", live_with(body, "OLD_SWITCH"), body, {})
    approved = deploy_prod.configs(settings(remove_env={"OLD_SWITCH": "owner instruction 2026-12-06"}), IMAGES)["billie-prod-rails"]
    assert env_guard.check_drops("rails", live_with(body, "OLD_SWITCH"), body, approved["_remove_env"]) == \
        [("OLD_SWITCH", "owner instruction 2026-12-06")]
    # The 2026-12-04 failure: live had the administrator list, the new template did not.
    without = dict(body, template={"containers": [{"env": [e for e in body["template"]["containers"][0]["env"]
                                                           if e["name"] != "BILLIE_ADMIN_OWNER_IDS"]}]})
    with pytest.raises(RuntimeError, match="BILLIE_ADMIN_OWNER_IDS"):
        env_guard.check_drops("rails", live_with(body), without, {})


def test_protected_configuration_cannot_be_authorized_for_removal():
    for name in ("BILLIE_ADMIN_OWNER_IDS", "BILLIE_ORIGIN_AUTH_SECRET", "BILLIE_FEATURE_RECEIVABLES", "DATABASE_URL"):
        with pytest.raises(ValueError, match="protected"):
            deploy_prod.configs(settings(remove_env={name: "owner instruction"}), IMAGES)
    for bad in ({"OLD_SWITCH": ""}, {"lower": "ref"}, ["OLD_SWITCH"]):
        with pytest.raises(ValueError, match="remove_env"):
            deploy_prod.configs(settings(remove_env=bad), IMAGES)


def test_the_reviewed_identities_differ_per_environment():
    prod, dev = env_guard.admin_owner_ids("prod"), env_guard.admin_owner_ids("dev")
    assert prod == [ADMIN] and not set(prod) & set(dev)


def test_public_registration_setting_closes_and_reopens_both_services():
    """Private beta (owner instruction 2026-12-05): one setting per service, explicit in both templates."""
    closed = deploy_prod.configs(dict((k, dict(v, public_registration="closed")) for k, v in settings().items()), IMAGES)
    assert env(closed["billie-prod-rails"])["BILLIE_PUBLIC_REGISTRATION"] == "closed"
    assert env(closed["billie-prod-identity"])["REGISTRATION_ENABLED"] == "false"
    assert "BILLIE_PUBLIC_REGISTRATION" not in env(closed["billie-prod-identity"])
    reopened = deploy_prod.configs(dict((k, dict(v, public_registration="open")) for k, v in settings().items()), IMAGES)
    assert env(reopened["billie-prod-rails"])["BILLIE_PUBLIC_REGISTRATION"] == "open"
    assert env(reopened["billie-prod-identity"])["REGISTRATION_ENABLED"] == "true"
    # Without the key nothing changes from the earlier templates (open, no Rails variable).
    default = deploy_prod.configs(settings(), IMAGES)
    assert "BILLIE_PUBLIC_REGISTRATION" not in env(default["billie-prod-rails"])
    assert env(default["billie-prod-identity"])["REGISTRATION_ENABLED"] == "true"
    for bad in ("Closed", True, "off"):
        with pytest.raises(ValueError):
            deploy_prod.configs(settings(public_registration=bad), IMAGES)
    # Once live, the switch is protected configuration: a later deploy cannot silently drop it.
    assert {"BILLIE_PUBLIC_REGISTRATION", "REGISTRATION_ENABLED"} <= env_guard.protected()


def test_mail_delivery_setting_is_rails_only_default_off_and_reversible():
    """Private Beta mail switch: nothing changes unless the setting is present; Identity is never touched."""
    default = deploy_prod.configs(settings(), IMAGES)
    assert "BILLIE_MAIL_DELIVERY" not in env(default["billie-prod-rails"])
    suspended = deploy_prod.configs(dict((k, dict(v, mail_delivery="suspended")) if k.endswith("rails") else (k, v)
                                         for k, v in settings().items()), IMAGES)
    assert env(suspended["billie-prod-rails"])["BILLIE_MAIL_DELIVERY"] == "suspended"
    assert env(suspended["billie-prod-identity"])["MAIL_DELIVERY"] == "postmark"
    assert "BILLIE_MAIL_DELIVERY" not in env(suspended["billie-prod-identity"])
    assert "POSTMARK_API_TOKEN" in env(suspended["billie-prod-rails"])  # credentials stay bound
    back = deploy_prod.configs(dict((k, dict(v, mail_delivery="postmark")) if k.endswith("rails") else (k, v)
                                    for k, v in settings().items()), IMAGES)
    assert env(back["billie-prod-rails"])["BILLIE_MAIL_DELIVERY"] == "postmark"
    for bad in ("Suspended", True, "off"):
        with pytest.raises(ValueError):
            deploy_prod.configs(settings(mail_delivery=bad), IMAGES)
    assert "BILLIE_MAIL_DELIVERY" in env_guard.protected()


def test_the_previous_serving_revisions_are_recorded_before_the_first_patch(tmp_path, monkeypatch):
    """A rollout that fails after the Rails PATCH still leaves the rollback target on disk. All Google calls are stubs."""
    commit = "a" * 40
    folder = tmp_path / "audit" / commit
    folder.mkdir(parents=True)
    backup = tmp_path / "production-20261210T000000Z.dump.gpg"
    folder.joinpath("gates.jsonl").write_text("".join(
        deploy_prod.json.dumps({"stage": stage, "result": "passed", "evidence": str(backup) if stage == "backup" else "x"}) + "\n"
        for stage in ("preflight", "backup", "rehearse", "migrate")))
    Path(f"{backup}.production-{commit[:12]}.json").write_text(
        deploy_prod.json.dumps({"commit": commit, "result": "passed", "approval": "auto-test"}))
    settings_file = tmp_path / "settings.json"
    settings_file.write_text(deploy_prod.json.dumps(settings()))
    monkeypatch.setenv("BILLIE_RELEASE_APPROVAL", "auto-test")
    monkeypatch.setattr(sys, "argv", ["deploy_prod.py", commit, str(settings_file), commit, commit,
                                      "--audit", str(tmp_path / "audit")])
    monkeypatch.setattr(deploy_prod.subprocess, "check_output", lambda command, text=True:
                        f"rails {commit}\nidentity {commit}\n" if command[-1] == "--plan" else
                        f"rails {IMAGES['rails']}\nidentity {IMAGES['identity']}\n")
    monkeypatch.setattr(deploy_prod, "make_get", lambda: None)
    live = {kind: {"service": f"billie-prod-{kind}", "revision": f"billie-prod-{kind}-00019-old", "settled": True,
                   "traffic": 100, "image": IMAGES[kind], "digest": DIGEST} for kind in deploy_prod.SERVICES}
    monkeypatch.setattr(deploy_prod.release_verify, "live_state", lambda kind, get: live[kind])
    monkeypatch.setattr(deploy_prod, "approved_web_policy", lambda root, commit: "v1")
    out = folder / "cloud-run-previous.json"

    def deploy(*args):
        assert out.is_file(), "the rollback target must exist before the first PATCH"
        raise RuntimeError("billie-prod-identity PATCH failed after billie-prod-rails was updated")

    monkeypatch.setattr(deploy_prod, "deploy", deploy)
    with pytest.raises(RuntimeError):
        deploy_prod.main()
    recorded = deploy_prod.json.loads(out.read_text())
    assert recorded["commit"] == commit
    assert recorded["previous"] == live
    assert out.stat().st_mode & 0o777 == 0o600
    assert not (folder / "cloud-run-release.json").exists()
