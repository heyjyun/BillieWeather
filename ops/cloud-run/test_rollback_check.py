"""ops/cloud-run/rollback_check.py: a rollback never drops the approved private-beta controls (offline, no gcloud)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import production_features as pf  # noqa: E402
import rollback_check as rc  # noqa: E402

MANIFEST = pf.load()
NEW = "27a8cba88379579640c770e4862bff08a7174820"
OLD = "c40344933859" + "0" * 28
MIN = "5a6832a10cfc267a26144a70dcf5394d0d262632"
ADMINS = "22aeef3a-184c-4609-80f8-01917b26d94a"
RAILS_ENV = {"BILLIE_FEATURE_RECEIVABLES": "1", "BILLIE_FEATURE_ASK_BILLIE_GLOBAL": "1", "BILLIE_PRODUCTION_AI_LIVE": "1",
             "BILLIE_WEB_GOOGLE_VERIFIED": "1", "BILLIE_MODULE_SYNC": "1", "BILLIE_ADMIN_OWNER_IDS": ADMINS,
             "BILLIE_PUBLIC_REGISTRATION": "closed"}


def ancestor(old, new):
    return new == NEW or (new == MIN and old == MIN)


def test_registration_entries_carry_the_code_minimum():
    for fid in ("public_registration_closed", "public_registration_closed_identity"):
        assert next(f for f in MANIFEST["required"] if f["id"] == fid)["min_commit"] == MIN


def test_the_live_release_revisions_are_compliant():
    assert rc.evaluate(MANIFEST, "rails", "billie-prod-rails-00022-4hx", RAILS_ENV, [NEW], ancestor) == ("COMPLIANT", [])
    assert rc.evaluate(MANIFEST, "identity", "billie-prod-identity-00014-l4x", {"REGISTRATION_ENABLED": "false"}, [NEW],
                       ancestor) == ("COMPLIANT", [])


def test_the_pre_private_beta_revisions_are_refused():
    old_env = {k: v for k, v in RAILS_ENV.items() if k not in ("BILLIE_PUBLIC_REGISTRATION", "BILLIE_ADMIN_OWNER_IDS")}
    verdict, reasons = rc.evaluate(MANIFEST, "rails", "billie-prod-rails-00021-qj9", old_env, [OLD], ancestor)
    assert verdict == "REFUSED"
    assert any("predates 5a6832a10cfc" in r for r in reasons)
    assert any("BILLIE_ADMIN_OWNER_IDS" in r for r in reasons) and any("BILLIE_PUBLIC_REGISTRATION" in r for r in reasons)
    verdict, _ = rc.evaluate(MANIFEST, "identity", "billie-prod-identity-00013-f62", {"REGISTRATION_ENABLED": "true"}, [OLD], ancestor)
    assert verdict == "REFUSED"


def test_new_enough_code_without_the_env_needs_an_env_preserving_redeploy():
    env = dict(RAILS_ENV, BILLIE_PUBLIC_REGISTRATION="open")
    verdict, reasons = rc.evaluate(MANIFEST, "rails", "billie-prod-rails-00023-x", env, [NEW], ancestor)
    assert verdict == "REDEPLOY" and reasons
    text = rc.strategy(verdict, "rails", "billie-prod-rails-00023-x", [NEW])
    assert "gcloud run services update billie-prod-rails" in text and "never update-traffic" in text
    assert "update-traffic" in rc.strategy("COMPLIANT", "rails", "billie-prod-rails-00022-4hx", [NEW])


def test_an_untagged_image_is_unverifiable_and_refused():
    verdict, reasons = rc.evaluate(MANIFEST, "rails", "billie-prod-rails-00022-4hx", RAILS_ENV, [], ancestor)
    assert verdict == "REFUSED" and "unverifiable" in reasons[0]


def test_main_reads_revisions_and_exits_by_the_worst_verdict():
    def gcloud(*args):
        if args[:3] == ("run", "revisions", "describe"):
            new = args[3].endswith(("00022-4hx", "00014-l4x"))
            env = RAILS_ENV if "rails" in args[3] else {"REGISTRATION_ENABLED": "false"}
            if not new:
                env = {}
            digest = "sha256:" + ("b" if new else "a") * 64
            return {"spec": {"containers": [{"image": f"repo/x@{digest}", "env": [{"name": k, "value": v} for k, v in env.items()]}]}}
        if args[:4] == ("artifacts", "docker", "tags", "list"):
            return [{"tag": f"p/{NEW}", "version": "v/sha256:" + "b" * 64}, {"tag": f"p/{OLD}", "version": "v/sha256:" + "a" * 64}]
        raise AssertionError(args)
    assert rc.main(["check", "rails=billie-prod-rails-00022-4hx", "identity=billie-prod-identity-00014-l4x"], gcloud, ancestor) == 0
    assert rc.main(["check", "rails=billie-prod-rails-00021-qj9"], gcloud, ancestor) == 2
