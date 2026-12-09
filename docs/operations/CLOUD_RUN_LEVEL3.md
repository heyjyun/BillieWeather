# Cloud Run Level 3 (Production, 2026-12-06)

> Superseded on 2026-12-09 by [CLOUD_RUN_STANDBY.md](CLOUD_RUN_STANDBY.md) (local-first Production standby). Level 3 is its rollback target.

Owner instruction, 2026-12-06. Supersedes [CLOUD_RUN_LEVEL2.md](CLOUD_RUN_LEVEL2.md). Authoritative definition:
`ops/cloud-run/service.py` (`LIMITS`, `WEB_CONCURRENCY`, concurrency, `max_instances`, `minInstanceCount: 0`), tested in
`ops/cloud-run/test_service.py`. Scheduled jobs keep their own limits (`JOB_LIMITS` in `scheduled_jobs.py`, tested).
Region `us-east5`, project `billieweather`. Do not go beyond Level 3 without a new owner instruction.

| | Rails `billie-prod-rails` | Identity `billie-prod-identity` |
| --- | --- | --- |
| Level 2 (rollback target) | 2 vCPU, 4 GiB, concurrency 10, `WEB_CONCURRENCY=2`, min 1 / max 3 | 1 vCPU, 1 GiB, concurrency 10, min 1 / max 2 |
| **Level 3 (now)** | **4 vCPU, 8 GiB, concurrency 20, `WEB_CONCURRENCY=4`, min 0 / max 3** | **2 vCPU, 2 GiB, concurrency 10, min 0 / max 2** |
| Revision | `billie-prod-rails-00039-wey` (was `-00036-yec`) | `billie-prod-identity-00028-vim` (was `-00024-giw`) |

Unchanged: timeout 300 s, Gen2, request-based billing, startup CPU boost, images, env, secrets, volumes, service
account, IAM (`allUsers` invoker behind the `billie-prod-edge` origin guard), domains, `RAILS_MAX_THREADS=5`,
Identity `DB_POOL_MAX=3`. Both the service-level floor (`run.googleapis.com/minScale`, now absent) and the revision-level
`autoscaling.knative.dev/minScale` (`'0'`) are zero, so both services scale to zero. Cost: the first request after an
idle period waits for a cold start. Measured container startup (Cloud Monitoring `startup_latencies`, 2026-12-06):
Rails about 35 s (p50 34.6 s, p99 36.3 s: four-worker Puma preload plus the uploads bucket mount), Identity about
5.1 s. A cold Identity request answered in 5.5 s versus 0.2 s warm. A 35 s first request can exceed browser or edge
patience; owner decision pending (see below).

Scale-to-zero check (2026-12-06 07:00-07:35 UTC): Identity reached zero instances after about ten idle minutes and
served the next request cold. Rails did not reach zero in the window, because public internet scanners request the
`api.billieweather.com` origin about every five minutes (`/index.php?...com_acym`, `/wp-admin/...`, 404s that still start
and keep an instance) and a real user session was active at 07:09. The configuration allows zero (service-level
`minScale` absent, revision-level `minScale` 0); in practice Rails stays warm while such background traffic runs.
Blocking scanner paths at the Cloudflare edge before they reach Cloud Run would let it idle to zero; that is an edge
change that needs the owner's approval and was not made.

## Concurrency, workers and connections

Four workers of five threads give twenty threads, which equal the Cloud Run concurrency of twenty, and use four vCPUs
(MRI threads share one GVL per process). Each process has a five-connection Active Record pool: at most 20 per Rails
instance and 60 at three instances; Identity 3 per instance, 6 at two. Production connects through the Neon pooler
(PgBouncer, transaction mode); a 0.25 CU compute allows about 112 server connections, so 66 client connections cannot
exhaust it. Action Cable's LISTEN session uses the direct endpoint, one per process, at most 12. Measured memory at
Level 2 with two workers was about 0.76 GiB; four workers need about 1.5–2 GiB of the 8 GiB. The live Neon connection
count was not measured (no Production database access from this change).

## Rollback to Level 2 (config only, keeps current code)

```sh
gcloud run services update billie-prod-rails --project billieweather --region us-east5 \
  --cpu 2 --memory 4Gi --concurrency 10 --update-env-vars WEB_CONCURRENCY=2
gcloud run services update billie-prod-identity --project billieweather --region us-east5 --cpu 1 --memory 1Gi
TOK=$(gcloud auth print-access-token); B=https://run.googleapis.com/v2/projects/billieweather/locations/us-east5/services
for s in billie-prod-rails billie-prod-identity; do   # one warm instance again (Level 2 floor)
  curl -sS -X PATCH -H "Authorization: Bearer $TOK" -H "Content-Type: application/json" "$B/$s?updateMask=scaling" \
    -d "{\"scaling\":{\"minInstanceCount\":1,\"maxInstanceCount\":$([ $s = billie-prod-rails ] && echo 3 || echo 2)}}"
done
```

Then restore `LIMITS`, `WEB_CONCURRENCY`, the concurrency and `minInstanceCount` lines in `service.py` and
`test_service.py` (git history of commit for this change). Traffic rollback to `billie-prod-rails-00036-yec` and
`billie-prod-identity-00024-giw` is `update-traffic --to-revisions <name>=100`, but it also reverts the code of any
release deployed since, and those revisions have a warm instance only through the service-level floor above.
Level 1 notes remain in CLOUD_RUN_LEVEL2.md.

## Cost

Idle cost is now zero for both services. Active rates (Tier 1, request-based, per instance-hour): Rails 4 vCPU + 8 GiB
about USD 0.42, Identity 2 vCPU + 2 GiB about USD 0.19, billed only while requests are processed; startup boost and
concurrency overlap are billed within that. A sustained peak at three Rails instances is about USD 1.26 per hour.
The USD 100 monthly budget and its 25/50/75/100% alerts are unchanged and have no shutdown action.
