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
| `BILLIE_AI_OPEN_ACCESS_UNTIL` | 2026-12-02T10:00:00Z | Time-boxed setting, not a feature switch |
| Feature Library modules (`ModuleCatalog`) | n/a | Availability comes from the shared schema, not the environment, so it is identical in Production |

Result: Receivables Risk was the only completed feature unintentionally excluded from Production.

## Administrator access, 2026-12-05

`BILLIE_ADMIN_OWNER_IDS` (User#developer?) is not a feature flag, but it gates every admin page: Support Admin,
Login History, Account Sync, AI catalog, Insight metrics, Billie Credits admin, Demo Data Studio, Avo and Sidekiq.
It was set by hand on `billie-prod-rails-00016-mjk` (2026-12-01) and dropped by the scripted deploy that created
`00019-69z` (2026-12-04 06:15Z, v0.9.1), because the deploy template replaces the whole environment. Since then it
is a deploy setting: `activate_prod.py settings --admin-owner-id <finance_owner_uid>`. Audit:
`docs/audits/ADMIN_DEMO_STUDIO_REGRESSION_AUDIT.md`.

## Desktop Stable

The Stable app shows the Receivables tab under Reports only when the server answers
`/api/client/v1/finance/receivables`, and only in builds that include the client code (`cbbe8da`, 2026-11-30). A
Stable build older than that cannot show it, whatever the server flag says.
