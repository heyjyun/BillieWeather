# Production feature flags and the feature-level release gate

Owner requirement, 2026-12-02. Permanent.

## Why this exists

Receivables Risk Prediction and Scenario Analysis were committed, tested and migrated in Production (migrations
`20261201100000` and `20261201100100`, applied 2026-12-01 04:25Z). They stayed invisible in Production anyway:
`Finance::Receivables.enabled?` needs `BILLIE_FEATURE_RECEIVABLES=1` there, the owner had asked for it, and no
release ever set it. Every gate checked health and authentication, but none checked that approved features were on.

## The gate

[`ops/production-features.json`](../../ops/production-features.json) is the list of features approved for
Production. [`ops/production_features.py`](../../ops/production_features.py) checks it:

| Where | Check | Fails when |
| --- | --- | --- |
| `ops/release.sh deploy` (settings path) | `production_features.py settings $BILLIE_CLOUD_RUN_SETTINGS` | a feature's settings key (e.g. `"receivables": true`) is missing for a service being deployed |
| `ops/release.sh acceptance` | `production_features.py check $BILLIE_PROD_API_URL` | any revision serving traffic lacks a required env value (read-only `gcloud run … describe`; secret values are never read), or an anonymous probe shows a feature's route missing (404 instead of a sign-in redirect / 401) |
| By hand, after an in-place `gcloud run services update` rollout | `SSL_CERT_FILE=<system roots> python3 -B ops/production_features.py check https://api.billieweather.com` | same |

An in-place rollout (`gcloud run services update … --image`) keeps the previous revision's env, so a flag that is
set once persists. The acceptance check is what proves it.

Adding a feature to Production: get the owner's approval, add its entry under `required` (env, settings key, probes),
and set the flag in the rollout. Turning one off: owner instruction, then move it to `intentionally_off` with the
reason. Tests: `python3 -m unittest ops/test_production_features.py`.

## Flag audit, 2026-12-02

Every environment-driven feature switch in `app/`, `config/`, `lib/` and `clients/universal/src` was reviewed, and
compared with live Rails `billie-prod-rails-00016-mjk`.

| Flag | Production | Verdict |
| --- | --- | --- |
| `BILLIE_FEATURE_RECEIVABLES` | **unset** | **Unintentionally excluded.** Owner approved; now required by the gate |
| `BILLIE_FEATURE_ASK_BILLIE_GLOBAL` | 1 | Approved, on |
| `BILLIE_PRODUCTION_AI_LIVE` | 1 | Approved, on |
| `BILLIE_WEB_GOOGLE_VERIFIED` | 1 | Approved, on |
| `BILLIE_MODULE_SYNC` | 1 | On |
| `SUPPORT_PAYMENTS_ENABLED` | unset | Intentionally off (community payment QR codes stay off until the owner enables payments) |
| `BILLIE_OCR_ENABLED` / `VITE_BILLIE_OCR_ENABLED` | unset | Intentionally off: server OCR needs the macOS-only CLI; the OCR program is still uncommitted work |
| `BILLIE_COMMAND_CROSS_USER_LEARNING` | unset | Intentionally off until the owner authorizes cross-user learning |
| `BILLIE_DEV_AI_LIVE`, `VITE_BILLIE_DEVELOPER_AI`, credential registry / intelligence / learning client routes | off | Intentionally Dev-only (AI Connections are Mac Dev app only, owner decision 2026-11-30) |
| `BILLIE_AI_OPEN_ACCESS_UNTIL` | 2026-12-02T10:00:00Z (removed 2026-12-04, expired) | Time-boxed setting, not a feature switch |
| Feature Library modules (`ModuleCatalog`) | n/a | Availability comes from the shared schema, not the environment, so it is identical in Production |

Result: Receivables Risk was the only completed feature unintentionally excluded from Production.

## Public registration switch (private beta, 2026-12-05)

| Flag | Service | Production | Meaning |
| --- | --- | --- | --- |
| `BILLIE_PUBLIC_REGISTRATION` | Rails | `closed` | `PublicRegistration`: closed Sign Up page, Devise `POST /users` 403, Google sign-up refused; unset or `open` = open; any other value = closed |
| `REGISTRATION_ENABLED` | Identity | `false` | `/v1/registrations`, Google flow completion and verified-registration completion answer 403 `registration_closed`; `/v1/config` reports `registration_open: false` |

Both come from the one `public_registration` deploy setting and are required entries
(`public_registration_closed`, `public_registration_closed_identity`). Team invitations, existing accounts, admin
access and `billie:accounts:provision` keep working. Details: [RELEASE_POLICY.md](RELEASE_POLICY.md).

## Required environment

A Cloud Run deploy replaces a service's whole environment with the rendered template (`ops/cloud-run/service.py`
manifest plus the deploy settings). A variable set by hand with `gcloud run services update` is dropped by the next
deploy: that removed `BILLIE_ADMIN_OWNER_IDS` from Production at `billie-prod-rails-00019-69z` (2026-12-04, v0.9.1),
and every admin page answered 404 until a release restores it (docs/audits/ADMIN_DEMO_STUDIO_REGRESSION_AUDIT.md).

| Configuration | Production Rails | Production Identity | Development Rails | Source |
| --- | --- | --- | --- | --- |
| Database target (`BILLIE_DB_ENV/HOST/NAME/TARGET_ID`, `DATABASE_URL`) | production | production | development | `service.py` `TARGETS`, Secret Manager |
| Signing keys (`BILLIE_SECRET_KEY_BASE` / `TOKEN_HMAC_KEY`), origin guard (`BILLIE_ORIGIN_AUTH_SECRET`), AI credential keys, identity assertion key, Google, Postmark | pinned versions | pinned versions | signing key only | `activate_prod.py settings` (`RAILS_VERSIONS`, `IDENTITY_VERSIONS`) |
| Hosts and origins (`BASE_URL`, `BILLIE_PUBLIC_HOSTS`, `CORS_ALLOWED_ORIGINS`), `BILLIE_WEB_POLICY_VERSION` | public origins | public origins | run.app | `deploy_prod.configs` |
| Approved features | `ops/production-features.json` | | | `production_features.py` |
| Administrators (`BILLIE_ADMIN_OWNER_IDS`) | admin@ (`22aeef3a-…d94a`) | not used | the four Development official accounts | `ops/cloud-run/admin_identities.json` (per environment, finance_owner_uid of that database) |

Safeguards (`ops/cloud-run/env_guard.py`):

- **No silent removal.** `deploy_prod.py` and `deploy_dev.py` compare the live template with the new one and refuse
  when a live variable would disappear. An intentional removal needs an explicit authorization per variable:
  `activate_prod.py settings … --remove-env rails:NAME="<owner approval reference>"` (Production) or
  `deploy_dev.py <commit> --remove-env NAME="<reference>"` (Development); the deploy log records each one.
- **Protected configuration** (administrators, signing keys, origin guard, database target, AI credential keys, policy
  version, public hosts, and every approved feature's variable) can never be removed that way; changing it means
  changing the deploy tooling in a reviewed commit.
- **Administrators** are written from the reviewed list; a public Production Rails deploy without exactly that list
  is refused, and the acceptance gate checks the serving revision (`administrator_access` feature,
  `ops/admin_access.py`).

Comparison on 2026-12-05: with release-style settings (receivables, Ask Billie, Google sign-in, administrators), the
generated Production templates match the live `billie-prod-rails-00021-qj9` and `billie-prod-identity-00013-f62`
exactly except `BILLIE_ADMIN_OWNER_IDS`, which is missing live. No other hand-set variable exists.
`BILLIE_AI_OPEN_ACCESS_UNTIL` (expired 2026-12-02T10:00Z) was dropped in the same deploy with no effect.

## Desktop Stable

The Stable app shows the Receivables tab under Reports only when the server answers
`/api/client/v1/finance/receivables`, and only in builds that include the client code (`cbbe8da`, 2026-11-30). A
Stable build older than that cannot show it, whatever the server flag says.
