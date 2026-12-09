# Cloud Run standby configuration (Production, 2026-12-09)

Owner instruction 2026-12-09 (local-first Production campaign, docs/campaigns/local-first-production/BRIEF.md).
Supersedes [CLOUD_RUN_LEVEL3.md](CLOUD_RUN_LEVEL3.md), which remains the rollback target. Authoritative definition:
`ops/cloud-run/service.py` (`LIMITS`, `WEB_CONCURRENCY`, `UVICORN_WORKERS`, concurrency, `max_instances`,
`startupCpuBoost`), tested in `ops/cloud-run/test_service.py`.

| | Requested by owner | Applied (live) | Why different |
| --- | --- | --- | --- |
| Rails `billie-prod-rails` | 8 vCPU, 32 GiB, min 0, max 3, boost off, request billing | **8 vCPU, 16 GiB, min 0, max 1, boost off, request billing**, concurrency 40, `WEB_CONCURRENCY=8`, revision `billie-prod-rails-00029-xm8` | quota |
| Identity `billie-prod-identity` | 8 vCPU, 32 GiB, min 0, max 3, boost off, request billing | **2 vCPU, 4 GiB, min 0, max 1, boost off, request billing**, concurrency 10 (2 workers × pool 3), `UVICORN_WORKERS=2` (effective from the next image build), revision `billie-prod-identity-00022-6mr` | quota |

## The quota (measured 2026-12-09)
Region us-east5, project billieweather: `CpuAllocPerProjectRegion` 20 vCPU, `MemAllocPerProjectRegion` 40 GiB.
Cloud Run enforces it twice:
1. **Per service at deploy time:** limit × service-level max instances ≤ 20 vCPU and ≤ 40 GiB
   (8 vCPU × 3 rejected: "requested 24000 allowed 20000"; 32 GiB × 3 rejected).
2. **Across all live instances in the region at revision start:** running Rails + Identity + scheduled jobs + the new
   revision during rollout overlap ≤ 20 vCPU / 40 GiB (Identity 8 vCPU / 20 GiB and later 2 vCPU revisions failed
   with "Quota exceeded for total allowable memory/CPU per project per region" while an 8 vCPU Identity was live).

A quota increase to 56 vCPU was filed through the Cloud Quotas API (preference
`billie-standby-cpu-us-east5`) and **auto-denied** ("cannot grant … at this moment", 20000 granted). A manual
increase request in the console (IAM & Admin → Quotas, with justification) is an owner action; if granted, change
`LIMITS`/`max_instances` and redeploy.

Chosen fit, worst case: Rails 8 + Identity 2 + one Rails rollout overlap 8 + one job 1 = 19 vCPU; 16 + 4 + 16 + 2 =
38 GiB. Two 8-vCPU services could not both run and still leave room for a rollout. Rails gets the 8 vCPU because it
serves the app; Identity's current image is a single uvicorn process and was 2 vCPU at Level 3. Measured Rails memory
at four workers was ~1.5–2 GiB, so 16 GiB is ample for eight.

Startup CPU boost is off as requested: expect a longer Rails cold start than the 35 s measured at Level 3 with
boost (to be measured during the failover drill). Service-level max instances were set with the v2 API
(`scaling.maxInstanceCount`), because gcloud has no service-level `--max` flag; revision-level max is also 1.

Failed revisions `billie-prod-identity-00020-cfs` and `-00021-mnk` never served traffic (quota at start).
`-00019-wps` (8 vCPU / 16 GiB) served briefly during the probe; all health checks stayed 200 throughout.

## Connections (Neon Free after the downgrade: 0.25–2 CU)
Rails: 8 processes × 5 pool = 40 pooled (PgBouncer transaction mode) + 8 direct LISTEN. Identity: 2 × 3 = 6.
Jobs: 2 each. Well under ~105 direct and ~100 pooled server slots at 0.25 CU.

## Rollback
Level 3 values in CLOUD_RUN_LEVEL3.md (`gcloud run services update … --cpu 4 --memory 8Gi --cpu-boost
--concurrency 20 --max-instances 3 --update-env-vars WEB_CONCURRENCY=4` plus service-level max 3 via the v2 API).
