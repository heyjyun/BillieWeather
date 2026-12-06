"""Configuration safeguards shared by deploy_prod.py and deploy_dev.py.

A Cloud Run deploy replaces the service's whole environment with the rendered template. A variable that exists only
on the live revision (set by hand with `gcloud run services update`) disappears silently. On 2026-12-04 that removed
BILLIE_ADMIN_OWNER_IDS from Production, and every admin page answered 404
(docs/audits/ADMIN_DEMO_STUDIO_REGRESSION_AUDIT.md). So:

- administrator identities come from the reviewed ops/cloud-run/admin_identities.json, per environment;
- a deploy refuses to drop any variable the live service has unless the settings authorize that exact removal
  (`remove_env: {NAME: "approval reference"}`), and protected variables can never be removed that way.
"""
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
IDENTITIES = HERE / "admin_identities.json"
FEATURES = HERE.parent / "production-features.json"
OWNER_UID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
ENV_NAME = re.compile(r"[A-Z][A-Z0-9_]{1,80}")
# Security and data-integrity configuration a deploy must never drop through remove_env. Approved Production
# features (ops/production-features.json) are added by protected().
PROTECTED = frozenset({
    "BILLIE_ADMIN_OWNER_IDS", "BILLIE_ORIGIN_AUTH_SECRET", "BILLIE_SECRET_KEY_BASE", "TOKEN_HMAC_KEY", "DATABASE_URL",
    "BILLIE_DB_ENV", "BILLIE_DB_HOST", "BILLIE_DB_NAME", "BILLIE_DB_TARGET_ID", "BILLIE_PUBLIC_HOSTS",
    "BILLIE_WEB_POLICY_VERSION", "BILLIE_MAIL_DELIVERY", "AI_CREDENTIALS_PRIMARY_KEY", "AI_CREDENTIALS_DETERMINISTIC_KEY",
    "AI_CREDENTIALS_KEY_DERIVATION_SALT", "BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY", "RAILS_ENV", "IDENTITY_ENV",
})


def admin_owner_ids(environment, path=IDENTITIES):
    """The reviewed finance_owner_uid list for "prod" or "dev"."""
    data = json.loads(Path(path).read_text())
    if data.get("format") != 1 or environment not in ("prod", "dev"):
        raise ValueError("unsupported admin_identities.json or environment")
    uids = [entry["finance_owner_uid"] for entry in data.get(environment, [])]
    if not uids or len(set(uids)) != len(uids) or any(not OWNER_UID.fullmatch(uid) for uid in uids):
        raise ValueError(f"admin_identities.json {environment}: needs distinct lowercase finance_owner_uid values")
    return uids


def protected(features=FEATURES):
    names = set(PROTECTED)
    for feature in json.loads(Path(features).read_text()).get("required", []):
        names.update(feature.get("env", {}))
    return names


def validate_removals(removals, features=FEATURES):
    """remove_env must be {NAME: non-empty approval reference}; protected names are refused."""
    if not isinstance(removals, dict):
        raise ValueError("remove_env must map each variable name to its approval reference")
    for name, reference in removals.items():
        if not isinstance(name, str) or not ENV_NAME.fullmatch(name):
            raise ValueError(f"remove_env: invalid variable name {name!r}")
        if not isinstance(reference, str) or len(reference.strip()) < 3:
            raise ValueError(f"remove_env: {name} needs an approval reference")
        if name in protected(features):
            raise ValueError(f"remove_env: {name} is protected configuration; change the deploy tooling in a reviewed commit")
    return removals


def env_names(template):
    return {entry["name"] for container in template.get("containers", []) for entry in container.get("env", [])}


def dropped_env(existing, body):
    """Variable names the live service template has and the new template lacks (names only, never values)."""
    return sorted(env_names(existing.get("template", {})) - env_names(body["template"]))


def check_drops(name, existing, body, removals):
    """Refuse unless every dropped variable is authorized; returns the authorized removals that happen."""
    dropped = dropped_env(existing, body)
    unapproved = [variable for variable in dropped if variable not in removals]
    if unapproved:
        raise RuntimeError(
            f"{name}: refusing a deploy that removes live environment variables {', '.join(unapproved)}. Add each "
            "one that is still needed to the deploy settings, or authorize its removal with remove_env "
            "{NAME: approval reference} (docs/operations/PRODUCTION_FEATURE_FLAGS.md › Required environment)")
    return [(variable, removals[variable]) for variable in dropped]
