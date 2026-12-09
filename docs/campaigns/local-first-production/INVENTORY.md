# Production dependency inventory (read-only discovery, 2026-12-09)

Collected by a discovery agent for session claude-002f0a8f. No Production resource was modified; secret values were not printed; DB queries were metadata/aggregate only (read-only transaction).

## 1. Database (Neon)
- Project `sparkling-sun-34139417` ("BillieWeather"), AWS us-east-2, **PostgreSQL 18.7**, org `org-orange-rain-26763420`. Endpoint autoscaling 0.25-8 CU, suspend timeout 0 (setting as reported), history retention 604800 s (7 d). Plan not exposed by neonctl project JSON (not determined).
- Branches: `production` (default, protected, logical size ~69 MB), `development`, ~35 `release-restore-*` and 4 `release-*` rehearsal/predeploy branches (each ~36-72 MB logical; created by ops/release_db.py migrate as restore points; cleanup candidates), `migrate-test-nickname` (archived).
- ONE database `neondb` (46 MB) on branch production, owner `neondb_owner`, three schemas: `public` (165 tables), `identity` (5 tables, written only by role `billie_identity_runtime`), `billie_release` (1 table, release marker). 154 sequences. ~39k live rows total (largest: finance_transactions 14 MB/25k rows, finance_fx_snapshots 2.4 MB, finance_audit_events 2.2 MB, finance_categories 1 MB, finance_statements 0.9 MB).
- Extensions: `pgcrypto 1.4`, `plpgsql`. Nothing exotic (no pgvector/postgis).
- Roles: `neondb_owner`, `billie_rails_runtime`, `billie_identity_runtime` (+ Neon-internal cloud_admin, neon_service, neon_superuser, token_roles). Grants: ops/cloud-run/runtime-grants.sql, ops/neon-release-provision.sql.
- Connections: runtime uses the Neon pooler (PgBouncer transaction mode; Rails sets advisory_locks:false, prepared_statements:false when pooled); Action Cable LISTEN uses the direct endpoint. `BillieDatabaseTarget.release_url!` (lib/billie_database_target.rb) refuses unknown targets: pinned target id `billieweather-production-sparkling-sun-34139417`, DB `neondb`, plus allowlist of Cloud Run job names. Local Production needs a new pinned target/allowlist (code change) and direct (non-pooled) connections.
- Rails `config/database.yml` production reads `DATABASE_URL` only. Identity-api reads `DATABASE_URL`, `DB_POOL_MAX`.
- ops/release_db.py constants: PROD_BRANCH=production, PROD_DB=neondb, PROD_OWNER=neondb_owner; backup/verify-backup (restore into throwaway local cluster) already exist.
- Local tooling present: psql 18.7 (matches server major), redis-server (not needed).

## 2. Application runtime
- Rails 8.1 on Ruby 4.0.10 (.ruby-version), Bullet Train base, Puma. Identity: Python 3.13, FastAPI + uvicorn, psycopg3 pool, bcrypt, pyjwt, httpx (services/identity-api, uv.lock).
- Jobs: Production sets `active_job.queue_adapter = :inline` (Sidekiq gem present but unused in prod). **No worker process, no Redis in Production** (Gemfile has redis; prod cache = `BillieCache` Postgres store via `BILLIE_SHARED_STATE=postgresql`, table `billie_cache_entries`; rate limits live there). Action Cable via custom Postgres LISTEN/NOTIFY adapter.
- Scheduled work = Cloud Run Jobs started by Cloud Scheduler (us-east4 triggers, jobs us-east5), all `rake billie:release:check <task>` on the Rails image or `python -m identity_api.maintenance --apply`:
  - billie-prod-fx hourly `7 * * * *` (ENABLED)
  - billie-prod-identity-retention hourly `23 * * * *` (ENABLED)
  - billie-prod-privacy-retention daily `41 9 * * *` (ENABLED)
  - billie-prod-command-retention daily `41 4 * * *` (PAUSED, job never run)
  - billie-prod-insight-outcomes hourly `17 * * * *` (PAUSED, never run)
  - Not provisioned in Prod: receivables sweep (`finance:receivables_sweep`), forecast learning (`billie-prod-learning`, `finance:forecast_outcomes_sweep`). Dev Mac already runs these via launchd agents (ops/launchd, ops/install-*-agent.sh, scripts ops/*-sweep.sh): good reuse pattern. Also non-prod job `billie-presentation-benchmark`, `perf-rtt-probe` (us-east1).
- Puma FX background thread is skipped when `K_SERVICE` is set; a local run must either run it or schedule `fx_sync_batch` via launchd (else rates go stale).
- Mail: Postmark (secrets `billie-prod-postmark-token`, `billie-prod-mail-from`), delivery gated by `BILLIE_MAIL_DELIVERY` / `MAIL_DELIVERY`.
- AI: Gemini (`billie-prod-gemini-api-key`, model), OpenAI key/model, BAIE Gemini keys s1-s3 + key registry (mounted as secret files /secrets/baie-s3/key, /secrets/baie-registry/registry.json); `BILLIE_PRODUCTION_BAIE_S3_*` and `BILLIE_PRODUCTION_AI_LIVE` env.
- OCR: no OCR service in the Production image (Dockerfile has no tesseract/vision); receipts' OCR extraction is stored as data (Finance::Receipt). Apple Vision OCR worker is client/Mac-side (vision_worker), so none to migrate.
- Active Storage in Production: `private_database` service for receipts, fixed-asset documents, feedback attachments, payment QR codes (bytes in Postgres table `private_storage_files`, inside the DB dump). Default service in config is `:local` (disk at /app/storage) unless S3/Cloudinary env is set (not set in Cloud Run).

## 3. Cloud Run (project billieweather, us-east5)
| | billie-prod-rails | billie-prod-identity |
|---|---|---|
| CPU/mem | 4 vCPU / 8 GiB | 2 vCPU / 2 GiB |
| scale | min 0 / max 3 | min 0 / max 2 |
| concurrency / timeout | 20 / 300 s | 10 / 300 s |
| billing | request-based (cpu-throttling=true), startup CPU boost on, Gen2, ingress all, no session affinity | same |
| env | WEB_CONCURRENCY=4, RAILS_MAX_THREADS=5, RAILS_ENV=production, BILLIE_SHARED_STATE=postgresql | DB_POOL_MAX=3 |
| volumes | `uploads` = GCS FUSE mount of bucket billieweather-production-uploads-575127624994 at /app/storage (bucket currently EMPTY, 0 bytes); secrets baie-s3, baie-key-registry | none |
| image | .../billie-images/rails@sha256:37917ba7... | .../billie-images/identity@sha256:caf8be8e... |
| service account | billie-prod-rails@ | billie-prod-identity@ |
| last deployed | 2026-12-09 05:34Z | 2026-12-09 05:35Z |
- No VPC connector. Cold start Rails ~35 s, Identity ~5 s (docs/operations/CLOUD_RUN_LEVEL3.md). Other services: billie-dev-rails, billie-dev-identity (Dev, Cloud Run, us-east5).
- Env var names (non-secret): BILLIE_DB_ENV/HOST/NAME/TARGET_ID, BASE_URL, BILLIE_MODULE_SYNC, RAILS_SERVE_STATIC_FILES, HIDE_THINGS, BILLIE_PUBLIC_HOSTS, BILLIE_FEATURE_ASK_BILLIE_GLOBAL, BILLIE_FEATURE_RECEIVABLES, BILLIE_PRODUCTION_AI_LIVE, BILLIE_WEB_GOOGLE_VERIFIED, BILLIE_MAIL_DELIVERY, BILLIE_PUBLIC_REGISTRATION (closed), BILLIE_ADMIN_OWNER_IDS, BILLIE_WEB_POLICY_VERSION; identity: IDENTITY_ENV, PUBLIC_URL, TRUSTED_PROXY_HOPS, RATE_LIMIT_STORE, CORS_ALLOWED_ORIGINS, EMAIL_VERIFICATION_REQUIRED, MAIL_DELIVERY, REGISTRATION_ENABLED. Values: read via `gcloud run services describe` and ops/production-features.json; ops/cloud-run/activate_prod.py settings are authoritative.
- Artifact Registry: one repo `billie-images` (DOCKER, ~6.3 GB). Buckets: billieweather-build-*, billieweather-dev-uploads-*, billieweather-production-uploads-* (empty), billieweather_cloudbuild (US). Enabled billable-relevant APIs: Cloud Run, Cloud Scheduler, Secret Manager, Artifact Registry, Cloud Build, Storage, Monitoring/Logging, BigQuery APIs (enabled; usage unchecked), Pub/Sub, generativelanguage. **No Cloud SQL, no Memorystore/Redis.** Budget USD 100/month alerts (no shutdown action).
- Rollback model: Cloud Run revisions (docs/operations/ROLLBACK.md; ops/cloud-run/rollback_check.py).

## 4. Cloudflare edge
- Worker `billie-prod-edge` (ops/cloudflare/worker.mjs, wrangler.toml, `workers_dev=false`, compat 2026-11-01). No KV/DO/R2 bindings; only vars + one secret.
- Hostnames: `api.billieweather.com` and `billieweather.com` (WEBSITE_HOST) -> Rails; `id.billieweather.com` -> Identity. Routes `api.billieweather.com/*` and `id.billieweather.com/*` are applied by ops/cloudflare/activate.sh/activate.py (not by wrangler deploy); zone already on Cloudflare (CLOUDFLARE_ACCOUNT_ID / ZONE_ID from env). Also email_routing.py and ops/cloudflare/site (static site).
- Mechanism: Worker `fetch()` proxies to origin URLs from vars `RAILS_ORIGIN`/`IDENTITY_ORIGIN` (`https://billie-prod-{rails,identity}-575127624994.us-east5.run.app`). `validOrigin()` REQUIRES https and hostname ending `.run.app`, so pointing the Worker at a Mac origin needs a code change (and/or Cloudflare Tunnel to a `*.run.app`-less hostname). Injects secret header `x-billie-origin-auth` (= `BILLIE_ORIGIN_AUTH_SECRET` on origins; fails closed 503 if absent/<32 chars) and `x-billie-client-ip`; strips spoofable forwarding headers; websocket pass-through for `/cable`; edge-caches only fingerprinted /assets and versioned public css/js; everything else cache-bypassed; sets HSTS/nosniff/etc.; rewrites Location back to public host. No health-check or failover logic in the Worker (single origin).
- Stable app embeds BILLIE_PROD_API_URL=https://api.billieweather.com, BILLIE_PROD_IDENTITY_URL=https://id.billieweather.com (ops/release-targets.env). Render web `srv-dbngjbrrjlhs738oms5g` is an unused fallback (auto-deploy off).

## 5. Secrets (Google Secret Manager, project billieweather) and consumers
Rails: billie-prod-rails-database-url (DATABASE_URL), billie-prod-rails-signing-key (BILLIE_SECRET_KEY_BASE), billie-prod-ai-primary-key / ai-deterministic-key / ai-key-derivation-salt (Active Record encryption for per-user AI credentials), billie-prod-rails-identity-assertion-public-key, billie-prod-origin-auth-secret, google-oauth-client-id/secret, postmark-token, mail-from, gemini-api-key, gemini-model, openai-api-key, openai-model, baie-key-registry, baie-s1/s2/s3-gemini-api-key (s3 mounted as file).
Identity: billie-prod-identity-database-url, billie-prod-identity-hmac-key (TOKEN_HMAC_KEY), billie-prod-identity-google-assertion-key (private; pairs with rails public key), origin-auth-secret, google-oauth-client-id/secret, postmark-token, mail-from.
Cloudflare Worker: ORIGIN_AUTH_SECRET = billie-prod-origin-auth-secret.
Must be identical when moving local (otherwise existing data/sessions break): ai-primary/deterministic/salt (encrypted columns unreadable otherwise), rails-signing-key (sessions/cookies/signed ids), identity-hmac-key (tokens), identity assertion key pair, origin-auth-secret (shared with Worker), Google OAuth client (redirect URIs unchanged since hostnames stay). Database URL secrets change. No Rails master.key/credentials used in prod (env-based). Dev has its own billie-dev-* set including billie-dev-redis-url.
Data security note: secrets exist only in GSM; local Production needs a local secret store (Keychain/root-only env file) plus a read of these values by an owner-authorized step; rotation not required.

## 6. Persistent files outside the DB
- Effectively none: uploads bucket is empty; receipts/documents/QR codes/feedback attachments are `private_database` blobs inside Postgres; bank statement imports and OCR extractions are DB rows. Rails log/tmp are ephemeral. Verify at cutover that no `/app/storage` disk-service blobs exist (bucket check above says none).
- Backups live locally: ~/BillieWeather-Backups/production/daily/*.dump.gpg (latest 2026-12-09 05:26Z, with manifest/verified/rehearsal JSONs), GPG recipient configured in ~/.billieweather-backup/config.

## 7. Existing tooling to reuse
- ops/release.sh stages: preflight, regression, backup (owner-only or GPG, manifest), rehearse (restore into disposable local cluster + migrations), migrate (Neon restore point branch + marker + migrations + runtime roles), deploy (Cloud Run + identity-verified), verify-deploy, deploy-render-fallback, acceptance, identity, classify. All Cloud Run/Neon specific; a local target needs new stage(s) or a sibling script.
- ops/release_db.py (backup, verify-backup, restore into throwaway cluster), ops/backup-daily.sh (03:30 launchd `com.billieweather.prod-backup`, GPG, 30-day retention, run/status/drill/install-agent), ops/doctor.sh, ops/infrastructure.py, ops/cloud-run/* (activate_prod.py settings, release_verify.py, rollback_check.py, scheduled_jobs.py renderers), ops/launchd/*.plist.template (agent-recover, dev-update, forecast-learning, insight-outcomes, receivables-sweep, prod-backup), ops/install-*-agent.sh pattern (copy scripts outside ~/Documents: launchd cannot read ~/Documents).
- ops/local-production/bin/privileged-setup.sh (commit 80cc0bc9): role account `_billieprod`, /Library/BillieWeather/production, disabled LaunchDaemons com.billieweather.prod.*, sudoers drop-in, pmset. Not yet run by owner (not verified here).
- docs/operations/ROLLBACK.md, SCHEDULED_JOBS.md, CLOUD_RUN_LEVEL3.md, AUTHORIZED_OPERATIONS.md, RELEASE_POLICY.md.

## Blockers / risks for moving Production local
1. Worker hard-codes `*.run.app` origins (validOrigin) and `x-billie-client-ip`/origin-auth model; need Worker change plus a tunnel (cloudflared) or port exposure; no failover logic, so Mac down = site down.
2. `BillieDatabaseTarget` pins Neon target ids; local Postgres needs a new allowed target and pooled-connection logic must be bypassed (direct connection, advisory locks on).
3. Neon pg18.7 vs local Homebrew psql 18.7: server must also be PG 18 (check Homebrew postgresql@18 availability; pgcrypto contrib required).
4. Secrets only in GSM: moving them locally requires an authorised read; origin-auth-secret must stay in sync with Worker.
5. Scheduled jobs (fx hourly, identity retention hourly, privacy daily) must be replicated as launchd jobs; FX Puma thread is disabled under K_SERVICE.
6. Cold-start/sleep: need pmset no-sleep, auto-restart (privileged-setup.sh covers), UPS/ISP considerations; Cloud Run currently scales to zero (zero idle cost), so local saves little money (DB is only 46 MB; Neon likely free/low tier).
7. Backup GPG private key reportedly missing on Mac mini (memory note), affecting restore drills; the backup dir is on the same Mac (needs offsite copy).
8. Neon branch sprawl (35 restore branches) is cleanup, not blocker; Neon PITR (7 d) would be lost.
