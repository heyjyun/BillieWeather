# Cloud Run Level 2 (Production, 2026-12-06)

> **Superseded by [Level 3](CLOUD_RUN_LEVEL3.md) the same day** (4 vCPU / 8 GiB Rails, 2 vCPU / 2 GiB Identity, minimum zero). This page remains the Level 1 rollback reference and the cost basis.

Owner instruction, 2026-12-06. Authoritative definition: `ops/cloud-run/service.py` (`LIMITS`, `WEB_CONCURRENCY`,
`max_instances`; tested in `ops/cloud-run/test_service.py`). Region `us-east5`, project `billieweather`.

| | Rails `billie-prod-rails` | Identity `billie-prod-identity` |
| --- | --- | --- |
| Level 1 (before) | 1 vCPU, 2 GiB, min 1 / max 3, `WEB_CONCURRENCY=0` | 1 vCPU, 512 MiB, min 1 / max 3 |
| **Level 2 (now)** | **2 vCPU, 4 GiB, min 1 / max 3, `WEB_CONCURRENCY=2`** | **1 vCPU, 1 GiB, min 1 / max 2** |
| Unchanged | concurrency 10, timeout 300 s, Gen2, request-based billing, startup CPU boost, all env, secrets, volumes, service account, IAM (`allUsers` invoker behind the `billie-prod-edge` origin guard), domains | same |
| Revision | `billie-prod-rails-00036-yec` (was `-00022-4hx`) | `billie-prod-identity-00024-giw` (was `-00014-l4x`) |

Minimum instances were already 1 at **service level** (`scaling.minInstanceCount`, set by `service.py`); the revision
template annotation `minScale: 0` is not what Cloud Run uses for the service floor.

## Why `WEB_CONCURRENCY=2`

Puma ran one process with five threads. MRI threads share one GVL, so a second vCPU would sit idle, and Cloud Run
concurrency ten queued five requests behind five threads. Two workers of five threads match concurrency ten and use
both vCPUs. Each process has its own five-connection Active Record pool (`RAILS_MAX_THREADS=5`), so one instance holds
at most ten database connections and three instances at most thirty (Identity: `DB_POOL_MAX=3` per instance, six at
two instances). Observed memory before the change peaked near 44% of 2 GiB (about 0.9 GiB) for one process; two
preloaded workers fit well inside 4 GiB. Production uses `BILLIE_SHARED_STATE=postgresql` for rate limits, cache and
Action Cable, so several processes and instances were already supported. `config/puma.rb` is unchanged.

## How it was applied

In place, no new image and no code: `gcloud run services update <service> --cpu/--memory [--update-env-vars
WEB_CONCURRENCY=2] --no-traffic --tag level2`, smoke on the tag URL, `update-traffic --to-latest`, `--remove-tags
level2`, and for Identity a v2 `PATCH ...?updateMask=scaling` (max 2). The full spec diff against the Level 1
description showed only the intended fields. Level 1 descriptions, metrics, probes and the old budget are preserved
in `~/BillieWeather-Releases/cloud-run/level2-20261206/`.

Future releases use `gcloud run services update --image ...` (RELEASE_POLICY.md), which keeps these settings. A
release that renders `service.py` (`deploy_prod.py`) now reproduces Level 2. Do not pass `--cpu`, `--memory`,
`--max-instances` or `WEB_CONCURRENCY` values from older notes.

Scheduled Cloud Run Jobs rendered by `ops/cloud-run/scheduled_jobs.py` copy the service's container limits. Jobs
rendered after this change would get 2 vCPU / 4 GiB; the existing jobs are unchanged. Pass the limits explicitly if
that is not wanted.

## Rollback (config only, keeps current code)

```sh
gcloud run services update billie-prod-rails --project billieweather --region us-east5 \
  --cpu 1 --memory 2Gi --update-env-vars WEB_CONCURRENCY=0
gcloud run services update billie-prod-identity --project billieweather --region us-east5 --memory 512Mi
# Identity service-level max back to 3 (Rails is unchanged at 3):
curl -sS -X PATCH -H "Authorization: Bearer $(gcloud auth print-access-token)" -H "Content-Type: application/json" \
  "https://run.googleapis.com/v2/projects/billieweather/locations/us-east5/services/billie-prod-identity?updateMask=scaling" \
  -d '{"scaling":{"minInstanceCount":1,"maxInstanceCount":3}}'
```

Then revert the `LIMITS`, `WEB_CONCURRENCY` and `max_instances` lines in `service.py` and `test_service.py`. Traffic
rollback to the exact Level 1 revisions is `update-traffic --to-revisions billie-prod-rails-00022-4hx=100` (and
`billie-prod-identity-00014-l4x=100`); that also reverts the code of any release deployed since, so prefer the config
rollback above, and follow it with `update-traffic --to-latest` if traffic was pinned.

## Cost and budget

On-demand Tier 1 idle rates (`0.0000025` USD per vCPU-s and GiB-s) put the always-on floor at about USD 38.9 per 30
days for Rails (2 vCPU + 4 GiB, was 19.4) and USD 13.0 for Identity (1 vCPU + 1 GiB, was 9.7): about USD 52 against
USD 29 before. A fully active Rails instance costs about USD 0.21 per hour, so a sustained peak at three instances is
about USD 0.63 per hour; Identity about USD 0.12 per hour per active instance. Requests, egress, free allowances,
Neon, Cloud Build and AI are separate. Budget `BillieWeather monthly usage`: USD 100 per month for the project, alerts at
25%, 50%, 75% and 100% of current spend, e-mail to the default billing recipients, **no** Pub/Sub topic and no
automatic shutdown. It tracks gross usage (credits excluded), so it is a spend alarm, not a credit balance.
