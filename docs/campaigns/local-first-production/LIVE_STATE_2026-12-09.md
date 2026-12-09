# Live state snapshot, 2026-12-09 (read-only evidence)

Collected 2026-12-09 ~21:31-21:35 UTC by a read-only evidence agent for lead claude-2070f229. No cloud change, no
deploy, no secret values printed. Repo HEAD at collection: `f43b8a3a`. Uncommitted in the checkout (not ours): `ops/local-production/campaign/*`,
`ops/local-production/agent/billie_agent/jobs.py`, `ops/local-production/release/`.

Commands are listed per section so each result can be re-run. Auth: gcloud account is the owner; neonctl, wrangler
(4.172.1) and cloudflared are logged in.

## 1. Cloud Run (project `billieweather`, region `us-east5`)

Command: `gcloud run services describe billie-prod-{rails,identity} --project=billieweather --region=us-east5 --format=yaml`
(env values and secret refs not reproduced).

| Item | billie-prod-rails | billie-prod-identity |
| --- | --- | --- |
| Serving revision (100%) | `billie-prod-rails-00029-xm8` (configurationGeneration 29, created ~10:13Z) | `billie-prod-identity-00023-9m4` (generation 23, ready 10:33Z) |
| Image digest | `sha256:37917ba7...eff33` (registry config created 2026-12-09 05:32Z) | `sha256:caf8be8e...d1a1e` (created 05:33Z) |
| Commit label | NOT FOUND. Image config Labels empty; revision labels only `billie-release=6024638` (meaning unverified); no commit-type env name | same (no label) |
| CPU / memory | 8 vCPU / 16Gi | 2 vCPU / 4Gi |
| Min / max instances | min not set (0 default) / max 1 (annotation maxScale `1`) | not set (0) / max 1 |
| Startup CPU boost | false | false |
| CPU billing | cpu-throttling true (request billing), gen2 | same |
| containerConcurrency | 40 | 10 |
| Env (names/values checked) | BILLIE_DB_ENV=production, RAILS_ENV=production, WEB_CONCURRENCY=8 (42 env vars) | BILLIE_DB_ENV=production, UVICORN_WORKERS=2 (24 env vars) |
| Traffic | latestRevision 100% | latestRevision 100% |
| URL | `billie-prod-rails-omi6yfwmza-ul.a.run.app` | `billie-prod-identity-omi6yfwmza-ul.a.run.app` |

Surprises:
- Identity live revision is `-00023-9m4`, but CLOUD_RUN_STANDBY.md and STATE.md say `-00022-6mr`. The doc is stale.
- Identity runs `UVICORN_WORKERS=2`, so the doc's "effective from the next image build" is now live.
- Image label lookup: `gcloud artifacts docker images describe ... --show-all-metadata` fails (Container Analysis API
  not enabled). The registry config blob was read directly via `curl` with the gcloud access token (token not printed).

## 2. Cloud Run Jobs and Cloud Scheduler

Command: `gcloud run jobs list --project=billieweather --region=us-east5`
Command: `gcloud scheduler jobs list --project=billieweather --location=us-east4`
(Scheduler is not offered in us-east5, per docs/operations/SCHEDULED_JOBS.md.)

Cloud Run Jobs (us-east5), all 1 CPU:
- billie-presentation-benchmark (2Gi, retries 0), last execution `billie-presentation-benchmark-whr7k`
- billie-prod-command-retention (2Gi), no execution listed
- billie-prod-fx (2Gi), last `billie-prod-fx-8lqnw`
- billie-prod-identity-retention (512Mi), last `billie-prod-identity-retention-d8hrk`
- billie-prod-insight-outcomes (2Gi), no execution listed
- billie-prod-privacy-retention (2Gi), last `billie-prod-privacy-retention-65tbm`

Cloud Scheduler (us-east4):

| Job | State | Schedule (UTC) |
| --- | --- | --- |
| billie-prod-command-retention | PAUSED | `41 4 * * *` |
| billie-prod-privacy-retention | ENABLED | `41 9 * * *` |
| billie-prod-identity-retention | ENABLED | `23 * * * *` |
| billie-prod-insight-outcomes | PAUSED | `17 * * * *` |
| billie-prod-fx | ENABLED | `7 * * * *` |

Surprises:
- Three cloud jobs are ENABLED (fx, identity-retention, privacy-retention). FAILOVER_PROTOCOL.md section on cloud jobs
  says to keep them PAUSED while local owns Production. Local does not own Production yet, so this may be correct
  pre-cutover, but it needs an explicit decision before cutover.
- `billie-presentation-benchmark` job exists in us-east5 with no scheduler trigger listed; not in SCHEDULED_JOBS.md
  (not checked further).

## 3. Neon (org `org-orange-rain-26763420`, plan `launch`)

Commands: `neonctl projects list --output json`, `neonctl project get sparkling-sun-34139417 --output json`,
`neonctl branches list --project-id sparkling-sun-34139417 --output json`, `neonctl api /projects/<id>/endpoints`.

Projects:
- `sparkling-sun-34139417` "BillieWeather" (Production), aws-us-east-2, PG 18, created 2026-11-07
- `odd-firefly-71205607` "BillieWeather Development", still exists, although Dev DB moved to local PG (commit e3b2b0d9)
- `polished-wildflower-21678740` "team-compass", separate project

Production project:
- Plan: org plan is `launch` (`managed_by: console`, updated 2026-11-30). The Neon Free downgrade in STATE.md W10 is
  NOT done. The STATE/ops-doc text "Neon Free after the downgrade" in CLOUD_RUN_STANDBY.md is therefore premature.
- Branches: 38 total. Protected: 1 (`production`, the default and primary). Default: `production` (`br-damp-sea-bd1swyfw`).
  Non-production branches: 31 `release-restore-*` (2026-11-29 to 2026-12-09), `development`,
  `migrate-test-nickname`, `release-rehearsal-20261126`, `release-migration-rehearsal-20261125`,
  `release-predeployment-20261125`.
- Endpoints (read_write): production `br-damp-sea-bd1swyfw` autoscaling 0.25-2 CU, suspend_timeout -1, pooler off.
  Other four read_write endpoints (`br-green-tree`, `br-crimson-dawn`, `br-tiny-cherry`, `br-nameless-hill`) use 0.25-8 CU.
- Settings: `block_public_connections` false, `allowed_ips` empty, `enable_logical_replication` false, maintenance window
  Wed 07:00-08:00 UTC, history_retention 604800 s (7 days).
- Storage: `production` logical_size 72,507,392 bytes (~69 MiB). Data transfer counter 1,552,584,802 bytes.
- Production branch compute_time_seconds 203460 (counter; not reset-checked).

Fence table check (read-only):
- Command: `PGOPTIONS='-c default_transaction_read_only=on' psql "$URL" -X -At -c "select ... to_regclass('billie_release.write_fence') ..."`,
  with `$URL` from `neonctl connection-string production --project-id sparkling-sun-34139417 --pooled=false`, not printed.
- Result: database `neondb`, server 18.7, `transaction_read_only` on. Schema `billie_release` EXISTS, with one table
  `target`. **Table `billie_release.write_fence` DOES NOT EXIST on Neon production.** This matches a58a0fc4 (the standby-only
  fence is expected on the local DB, not Neon), but is noteworthy if the cloud-side write fence was expected there.

## 4. Cloudflare

Worker `billie-prod-edge`:
- `cd ops/cloudflare && npx -y wrangler@4 deployments list --name billie-prod-edge`
- Live deployment 100%: version `69069a23-8a5a-4a6e-b970-159085a99c9d` (Upload, 2026-12-06 23:18Z). Earlier versions
  `64983482` (12-01), `828ca3b2` and `f1595779` (secret changes, 12-01).
- `npx -y wrangler@4 versions view 69069a23-... --name billie-prod-edge` bindings: only the 5 env vars (WEBSITE_HOST,
  RAILS_HOST, IDENTITY_HOST, RAILS_ORIGIN, IDENTITY_ORIGIN) and 2 secrets. **No Durable Object binding (COORDINATOR)
  in the deployed version. Handler list `fetch` only.**
- Committed source (`ops/cloudflare/wrangler.toml`, commit f9913cce, 2026-12-09 04:18Z, "Edge failover W7a") declares the
  Coordinator DO binding, its migration `v1`, and cron `* * * * *`. The source is ahead of the live Worker.
- Cron triggers on the live version could not be read (`wrangler triggers list` is not a valid command in 4.172.1).
  Unknown.
- Secrets on the live Worker: 2 names (values not read). Expected ones per wrangler.toml include
  ORIGIN_AUTH_SECRET, plus ACCESS_CLIENT_ID/SECRET and COORDINATOR_HMAC_KEY not yet set (not verified).

Tunnel:
- `cloudflared tunnel list`: `billie-prod-local`, ID `edd35dca-9a9e-4516-8b22-95bb1bcdd6f4`, created 2026-12-09T10:40:21Z,
  **0 connections**.
- `cloudflared tunnel info billie-prod-local`: "does not have any active connection."
- Secret `billie-prod-tunnel-credentials` exists in Secret Manager.

## 5. Budgets and Secret Manager (names only)

- `gcloud billing budgets list --billing-account=<redacted>`: **not readable.** Error SERVICE_DISABLED for
  `billingbudgets.googleapis.com` (no quota project set). Result: no budget information. Billing is enabled on the
  project.
- Production-related secret names (`gcloud secrets list --project=billieweather`):
  billie-prod-ai-deterministic-key, billie-prod-ai-key-derivation-salt, billie-prod-ai-primary-key,
  billie-prod-baie-key-registry, billie-prod-baie-s1-gemini-api-key, billie-prod-baie-s2-gemini-api-key,
  billie-prod-baie-s3-gemini-api-key, billie-prod-gemini-api-key, billie-prod-gemini-model,
  billie-prod-google-oauth-client-id, billie-prod-google-oauth-client-secret, billie-prod-identity-database-url,
  billie-prod-identity-google-assertion-key, billie-prod-identity-hmac-key, billie-prod-mail-from,
  billie-prod-openai-api-key, billie-prod-openai-model, billie-prod-origin-auth-secret, billie-prod-postmark-token,
  billie-prod-rails-database-url, billie-prod-rails-identity-assertion-public-key, billie-prod-rails-signing-key,
  billie-prod-tunnel-credentials.
- **`billie-prod-edge-coordinator-key` NOT FOUND** (named in wrangler.toml as the COORDINATOR_HMAC_KEY source).
  Not created yet.
- No Access/lease secrets found.

## 6. Local (Mac mini)

Commands: `ops/dev-update.sh status`, `lsof -nP -iTCP:<port> -sTCP:LISTEN`, `ls -ld /Library/BillieWeather`, `id _billieprod`,
`launchctl list | grep billie`.

- `ops/dev-update.sh status`: committed main `f43b8a3a` (build 1731). **Deployed `8b2fcb89` (not the committed head).**
  Dev.app build 1730, embeds deployed commit. No staged install. Web :3000 200, identity :8100 200. Last failure none.
  Stable app `/Applications/BillieWeather.app` not installed (expected for dry-run output).
- Listening: 5433 nothing (no local-production PostgreSQL); 5434 `postgres` pid 57110 (devdb); 3000 `ruby` pid 2679;
  8100 `python3` pid 2839.
- `/Library/BillieWeather`: **does not exist** (privileged-setup.sh not run; STATE.md lists it as PENDING owner).
- `id _billieprod`: **no such user** (same reason).
- launchd: `com.billieweather.devdb` (running), `com.billieweather.dev-update` loaded, `com.billieweather.campaign-status.claude-852f5f73` loaded.
  No `com.billieweather.prod.*` daemons.
- `pmset`: SleepDisabled 1.

## Differences from STATE.md / docs (summary)

1. Identity revision `-00023-9m4` live, docs say `-00022-6mr`.
2. Live Worker `billie-prod-edge` 69069a23 has no COORDINATOR Durable Object binding; source f9913cce declares it.
3. Cloudflare tunnel `billie-prod-local` has 0 connectors.
4. Neon org still on `launch` plan; Free downgrade not done (STATE W10 pending, docs say Free).
5. Neon has 38 branches, 31 `release-restore-*` still present.
6. `billie_release.write_fence` does not exist on Neon production (only `billie_release.target`).
7. Cloud Scheduler: 3 of 5 jobs ENABLED (fx, identity-retention, privacy-retention). Local does not yet own Production.
8. `billie-prod-edge-coordinator-key` secret does not exist.
9. Billing budgets cannot be listed (billingbudgets API disabled / no quota project).
10. Neon `development` branch and Neon "BillieWeather Development" project still exist after Dev moved to local.
11. `/Library/BillieWeather` and `_billieprod` absent; privileged setup not done.
12. Image commit label not readable from image config or env; the revision label `billie-release=6024638` is unexplained.
