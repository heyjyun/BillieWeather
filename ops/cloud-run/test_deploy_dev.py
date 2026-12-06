"""Development deploy template: reviewed Development administrators, never Production's (no network)."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import deploy_dev  # noqa: E402
import env_guard  # noqa: E402
from test_service import DIGEST, env  # noqa: E402


def test_development_rails_carries_the_reviewed_development_administrators():
    rails = env(deploy_dev.dev_body("rails", DIGEST))
    assert rails["BILLIE_ADMIN_OWNER_IDS"].split(",") == env_guard.admin_owner_ids("dev")
    assert "22aeef3a-184c-4609-80f8-01917b26d94a" not in rails["BILLIE_ADMIN_OWNER_IDS"]  # Production admin@
    assert rails["BILLIE_DB_ENV"] == "development"
    assert "BILLIE_ADMIN_OWNER_IDS" not in env(deploy_dev.dev_body("identity", DIGEST))


def test_a_development_deploy_refuses_to_drop_live_configuration():
    body = deploy_dev.dev_body("rails", DIGEST)
    names = [entry["name"] for entry in body["template"]["containers"][0]["env"]]
    live = {"template": {"containers": [{"env": [{"name": n} for n in [*names, "HAND_SET"]]}]}}
    with pytest.raises(RuntimeError, match="HAND_SET"):
        env_guard.check_drops("billie-dev-rails", live, body, {})
    assert env_guard.check_drops("billie-dev-rails", live, body, {"HAND_SET": "owner"}) == [("HAND_SET", "owner")]
