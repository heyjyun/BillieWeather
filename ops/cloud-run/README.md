# BillieWeather on Cloud Run

## Current state (2026-12-05)

Cloud Run **is** Production: the Cloudflare Worker `billie-prod-edge` forwards `billieweather.com`, `api.` and `id.`
to `billie-prod-rails`/`billie-prod-identity` only. Render `web` is a preserved fallback outside the request path.
`ops/release.sh deploy` targets Cloud Run, derives the image baselines from the serving digests' registry tags
(`release_verify.py baselines`; an unchanged service serves an image built at an older commit), and records the
verified result in `<audit>/<commit>/cloud-run-release.json`. `release_verify.py live` shows what is serving now.
The sections below are the takeover history; where they call Render the default, this section supersedes them.

## Takeover status, November 30, 2026 (evening)

Redis is replaced by PostgreSQL (`d7444cf`, `03adf7e`), the release pipeline applies Identity migrations
(`0d7b9c1`), Production manifests carry the edge origin guard and per-tier Gemini mounts (`0564e73`), and the
owner's activation workflow is `ops/cloud-run/activate_prod.py` (see
[the takeover record](../../docs/releases/2026-12-01-production-takeover.md)). The sections below describe the
earlier Development rollout and measurements; where they mention a Production Redis requirement, the PostgreSQL
shared state supersedes it.

## State on November 30, 2026

The application images for main commit `a4e4cabf1e83cd59679291b236a8b36d2b51b170` are in the immutable `billie-images` repository in `billieweather/us-east5`. Both Production and Development Neon endpoints are in AWS Ohio. Columbus is the geographically closest Cloud Run region. Development is the separate Neon project `odd-firefly-71205607`, main branch. Production is `sparkling-sun-34139417`, production branch.

| Workload | Verified image digest | Cloud Build |
| --- | --- | --- |
| Rails API and web | `sha256:0b3d3185d1c4c51cb782587420348292527449f9303af9c46382695115c61315` | [Successful build](https://console.cloud.google.com/cloud-build/builds;region=us-east5/0dd89043-3b50-44d2-a627-f968f7271f0d?project=billieweather) |
| Existing Identity API | `sha256:91a28a930e3cbc99a97d8a1d35ad45b94fef02993d791a4471bafef131576d33` | [Successful build](https://console.cloud.google.com/cloud-build/builds;region=us-east5/c5678f47-0c5e-483e-b77d-7cd2f7f7c31c?project=billieweather) |

Both private Development services are live from the same digests. The ready revisions are `billie-dev-rails-00001-d8g` and `billie-dev-identity-00001-np7`, at `https://billie-dev-rails-575127624994.us-east5.run.app` and `https://billie-dev-identity-575127624994.us-east5.run.app`. Anonymous requests are denied. With an invoker token, health returns 200 and the Rails account API returns 401. Neither service has a public IAM binding. `billie_rails_runtime` and `billie_identity_runtime` were created by SQL. They are not members of `neon_superuser` or any other role, and they cannot create objects in the database. An earlier provisioning attempt stopped with `InternalError_` (SQLSTATE XX000) because Neon rejects pre-hashed passwords in `CREATE ROLE`. The script now sends the Secret Manager password in plain text over the verified TLS session, and Neon stores it as SCRAM. Do not create these roles through the Neon API or console, because roles created there join `neon_superuser`. The python.org macOS Python may lack a CA bundle. Run `deploy_dev.py` with `SSL_CERT_FILE=/etc/ssl/cert.pem` rather than disabling verification. The Cloud Run Job `billie-presentation-benchmark` executes on demand. Its PostgreSQL 18 data exists only for the duration of each synthetic run.

The live Render API returned HTTP 200 at `/up` and HTTP 401 at `/api/client/v1/account` without a token. The release pins still point to the Render API and have an empty Production Identity origin. A read-only scan of installed Stable build 179 found all three forbidden localhost ports in its executable. The release record identifies this build as connected to Development. The owner must use the existing release and installation gates to replace that build before it can be accepted for Production. [Production release record](../../docs/releases/2026-11-29-production-backend.md)

## Finish the private Development deployment

1. From the main checkout on the authenticated owner's Mac, run the following command. It needs the existing pinned Development owner configuration in `.env.local`, the Identity virtual environment, and access to the two version 1 Secret Manager entries. The owner connection is direct and TLS verified. The script checks the endpoint, database, role and server marker before starting its role transaction.

   ```sh
   services/identity-api/.venv/bin/python ops/cloud-run/dev_roles.py --apply-development
   ```

2. Once the command confirms both pooled runtime logins, deploy the two images from the verified build. This command targets Development only. It resolves the commit-specific registry tags to digests, waits for readiness, checks unauthenticated denial, and verifies authenticated health and the Rails account boundary.

   ```sh
   python3 ops/cloud-run/deploy_dev.py a4e4cabf1e83cd59679291b236a8b36d2b51b170
   ```

3. Use the returned ready revision names and URIs for the service-level presentation rehearsal. Keep the existing Dev app on its pinned Development services. Supply the Google invoker identity in `X-Serverless-Authorization` when the app needs `Authorization` for its own token. Benchmark an authorized disposable synthetic account. Record first request after scale-to-zero, concurrent requests, warm p50/p95, actual Neon connections and a consented test-provider call before deciding on minimum instances.

The Development catalog audit found 72 public tables, four Identity tables and a single release-marker table. The sole BillieWeather login was `billie_development_owner`, with CREATEROLE and CREATEDB. Both `billie-dev-rails-database-url` and `billie-dev-identity-database-url` have enabled secret version 1. Each holds an independently generated credential, a pooled Development endpoint, verify-full TLS and the Linux CA bundle path. The owner command consumes the staged versions in memory. Its initial run creates both roles atomically. A rerun verifies existing logins, and a partial pre-existing role set stops for review.

Rails has an explicit inventory of 70 application tables, usage on their owned sequences, and read access to migration metadata and the marker. Finance audit records allow insert, read and user-requested erasure. FX snapshots allow insert and read, and FX sync state allows upsert and read. The AI meter can update only the columns used when settling or expiring a reservation. New tables need an explicit grant. Identity gets the account columns it reads, the insert columns for users, teams and memberships, four update columns on users, and access to the three Identity workflow tables. It reads its migration history. Ownership and migration privileges stay with the owner. The synthetic rehearsal exercised the grants twice, ran Identity schema checks, created an account with the restricted role, and rolled it back. [Grant definitions](runtime-grants.sql) · [Reviewed object list](dev_roles.py)

## Presentation measurements

A Cloud Run Job in Columbus used the published Rails image, 1 vCPU, 2 GiB, a fresh PostgreSQL 18 sidecar and synthetic records. Login used bcrypt cost 11. Sequential Rails requests went through Rack's integration session. Concurrent requests used HTTP against Puma with a separately authenticated cookie. The fixture imported seven distinct batches before loading the 700-row dashboard. The table shows the repeat run at the selected five-thread setting. [Five-thread execution](https://console.cloud.google.com/run/jobs/executions/details/us-east5/billie-presentation-benchmark-whr7k/tasks?project=billieweather)

| Operation | First | Warm median | Warm max |
| --- | ---: | ---: | ---: |
| New local PostgreSQL connection and SELECT 1 | 3.59 ms | 3.51 ms | 4.26 ms |
| Client API password login | 667 ms | 139 ms | 164 ms |
| CSV import, 100 rows with count verification | 622 ms | 94 ms | 193 ms |
| Dashboard HTML, 700 transactions | 286 ms | 29 ms | 75 ms |
| Recent dashboard data | 64 ms | 13 ms | 37 ms |
| Rules-based Insight | 172 ms | 75 ms | 196 ms |
| AI chat with deterministic provider response | 286 ms | 99 ms | 110 ms |

Sequential warm statistics use six samples per execution. Each execution issued 30 authenticated dashboard data requests in bursts of ten. The two ten-thread runs recorded median/p95 of 298/824 ms and 320/848 ms, with 11 PostgreSQL client connections at peak. The five-thread runs recorded 233/657 ms and 242/628 ms, with six connections at peak. These counts include the fixture process and exclude the observer. The private service template keeps Cloud Run request concurrency at ten and selects five Puma threads and five Rails pool slots per instance. At a three-instance limit, the configured Rails pools total 15 client slots, plus three for one Identity instance and any release or job connections. Measure actual pooled Neon usage after owner provisioning. [Ten threads, first](https://console.cloud.google.com/run/jobs/executions/details/us-east5/billie-presentation-benchmark-zsf79/tasks?project=billieweather) · [Ten threads, repeat](https://console.cloud.google.com/run/jobs/executions/details/us-east5/billie-presentation-benchmark-cm5ww/tasks?project=billieweather) · [Five threads, first](https://console.cloud.google.com/run/jobs/executions/details/us-east5/billie-presentation-benchmark-cqm95/tasks?project=billieweather)

A fresh five-thread test-mode Puma process reached its first HTTP 200 in 3.40 s and 3.61 s across the two runs. Warm health medians were 3.41 ms and 3.83 ms over twelve requests per run. The Job omits service ingress, the normal release startup check, and browser rendering. An independent Cloud Run execution negotiated certificate-verified TLS with the actual pooled Neon Development endpoint seven times, median 65.61 ms, maximum 83.66 ms. The TLS timing excludes authentication and SQL. Real provider generation and Postmark delivery still require their respective credentials.

## Infrastructure and dependencies

- Cloud Run, Cloud Build, Artifact Registry, Secret Manager, IAM, Resource Manager and Billing Budgets APIs are enabled. The regional source bucket has public access prevention, uniform IAM, and a two-day source-object lifecycle. The builder has registry writer access on its repository, object viewer on the staging bucket, and logging writer on the project. Runtime accounts have accessor grants on their own individual secrets. The fixture Job's service account has no project role.
- Both HTTP services use request-based CPU and startup boost, concurrency ten, minimum zero. Rails has 1 vCPU and 2 GiB. Production Rails permits three instances with shared Redis. For the IAM-private Development baseline, a single Puma process uses memory cache and async Action Cable. Its service limit is one, and rate-limit counters reset when that process exits. A separate TLS Redis secret enables the three-instance Development configuration. A rollout can briefly overlap revisions. Identity has 1 vCPU, 512 MiB, a three-connection pool and a one-instance limit because its IP/email windows are in memory. Registration attempt state also persists in the database.
- **Production Level 3 (2026-12-06):** Rails 4 vCPU, 8 GiB, concurrency 20, four Puma workers, up to three instances; Identity 2 vCPU, 2 GiB, up to two; both scale to zero. Scheduled jobs keep 1 vCPU with 2 GiB (Rails) or 512 MiB (Identity). The Development values in this section are unchanged. See [CLOUD_RUN_LEVEL3.md](../../docs/operations/CLOUD_RUN_LEVEL3.md).
- The Render Redis internal hostname is restricted to its private network. A disposable password-protected TLS Redis worker and the candidate Rails image passed hostname-mismatch rejection, two-client counter increments with expiry, and Action Cable messages between two adapters. Production still needs a reachable shared TLS endpoint. Before public cutover, repeat the rate-limit and authenticated disconnect checks across real service instances, including the Render rollback path. Secure reuse of Render Key Value requires approved egress and allowlisting. [Redis verification](https://console.cloud.google.com/cloud-build/builds;region=us-east5/1b28199c-85a0-48b8-9ac2-9b4edba4eab2?project=billieweather) · [Render networking](https://render.com/docs/key-value)
- Private receipt and QR bytes remain in Neon. Other Active Storage disk files, including profile photos, use a private Cloud Storage volume at `/app/storage`. Two separate Cloud Run executions using the Development Rails service account wrote, read, compared and removed one synthetic object. The subsequent Storage API lookup returned 404. Before Production cutover, inventory existing blob service names and reconcile any Render-local files and checksums into the Production location. Continue using the configured provider for existing external blobs. [Volume configuration](https://docs.cloud.google.com/run/docs/configuring/services/cloud-storage-volume-mounts)
- Short Active Job tasks run inline. Request-based services omit the Puma FX thread. Existing Development and Render processes retain the synchronizer. The optional `billie-{dev,prod}-fx` Job uses `fx_job.py`, the normal release check, the database lock, backoff and pending-history loop. Its Development definition passed Google validation. Production runs `billie-prod-fx` hourly through Cloud Scheduler, derived from the live service by `scheduled_jobs.py` (since 2026-12-01; see docs/operations/SCHEDULED_JOBS.md, which also covers `billie-prod-identity-retention`). The Rails image installs `curl`, which the FX providers require.
- Production Identity requires Postmark with a verified sender, required email verification and explicit CORS. Private Development uses memory mail. Preserve the existing environment-specific Rails signing key and Identity HMAC key at cutover, the three Active Record AI encryption keys, and all enabled OAuth credentials and callback origins. OAuth secret bindings are paired. Complete live mail and AI checks with synthetic, consented test inputs.
- Cloud Run reads an OCI image, HTTP port, readiness path, resource limits, environment variables and secret versions. The later Python API can implement the same contracts. The client API paths, Devise password hashes, session revocation, Identity endpoints and PostgreSQL schema remain release compatibility requirements.

## Build and reproduce

Use a committed main snapshot and the private source bucket. The archive uses an allowlist and excludes local dotenv and key files. From the main checkout with a selected full commit in `REVISION`, use the following commands.

```sh
set -eu
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
ops/cloud-run/source.sh "$REVISION" > "$archive"
object="gs://billieweather-build-575127624994/source-$REVISION.tgz"
gcloud storage cp --no-clobber "$archive" "$object" --project=billieweather
for service in rails identity; do
  gcloud builds submit "$object" --region=us-east5 --project=billieweather \
    --config=ops/cloud-run/cloudbuild.yaml \
    --substitutions="_SERVICE=$service,_REVISION=$REVISION"
done
```

Existing immutable tags identify a completed build. Reuse their digests when resuming. A second disposable rehearsal started both published images through their production entry points with restricted roles. Both services passed their health checks within 16 seconds on the build worker. The anonymous Rails account request returned 401, and Identity advertised required verification, Postmark and the expected Tauri CORS origin. The mail credential was synthetic and no mail was sent. [Production-mode rehearsal](https://console.cloud.google.com/cloud-build/builds;region=us-east5/8cb7c39a-ae0a-423e-9fa0-04a09c3f478a?project=billieweather)

The release image creates `log`, `tmp/pids` and `storage` before asset compilation, and the non-root runtime can write its logs. The Docker build uses a loopback DB sentinel and compiles without deployment credentials. `fixture_job.py` renders the disposable measurement Job from a Rails digest. The worker executes the current committed benchmark script supplied with its template.

The targeted Rails database, runtime configuration and FX suites passed 26 tests and 204 assertions. The Identity target, configuration and registration suites passed 74 tests with one Starlette test-client deprecation warning. Both workers used disposable PostgreSQL. A final joint rehearsal repeated startup and anonymous-denial checks after narrowing audit, FX and AI permissions and checked the effective grants. [Rails results](https://console.cloud.google.com/cloud-build/builds;region=us-east5/c14d856e-fd36-4bf5-808a-1afd2aa035a6?project=billieweather) · [Identity results](https://console.cloud.google.com/cloud-build/builds;region=us-east5/e8cc5e4d-7f5f-499e-a286-d9f4449d5a11?project=billieweather) · [Final role and startup rehearsal](https://console.cloud.google.com/cloud-build/builds;region=us-east5/d954df1a-0f1e-4cdc-a676-c17b93d99abf?project=billieweather)

## Production approval and rollback

### Prepare the private Cloud Run candidate

Run the existing `preflight`, `backup`, `rehearse` and `migrate` stages for the approved full commit. They retain the upstream, backup and owner approval requirements. To select the Cloud Run deploy stage, supply a JSON file containing only public origins and numbered Secret Manager references:

```json
{
  "rails": {"origin": "https://api.billieweather.com",
            "secret_versions": {
    "DATABASE_URL": 1, "BILLIE_SECRET_KEY_BASE": 1, "POSTMARK_API_TOKEN": 1, "MAIL_FROM": 1,
    "AI_CREDENTIALS_PRIMARY_KEY": 1, "AI_CREDENTIALS_DETERMINISTIC_KEY": 1,
    "AI_CREDENTIALS_KEY_DERIVATION_SALT": 1, "BILLIE_ORIGIN_AUTH_SECRET": 1},
            "baie_layers": ["S3,flash,<model>,,<rpm>,<monthly requests>,<monthly tokens>,<monthly cost micros>",
                            "S2,flash-lite,<model>,,<rpm>,<monthly requests>,<monthly tokens>,<monthly cost micros>"]},
  "identity": {"origin": "https://id.billieweather.com",
               "secret_versions": {
    "DATABASE_URL": 1, "TOKEN_HMAC_KEY": 1, "POSTMARK_API_TOKEN": 1, "MAIL_FROM": 1, "BILLIE_ORIGIN_AUTH_SECRET": 1}}
}
```

`ops/cloud-run/activate_prod.py settings` writes this file (mode 0600) with the highest enabled version of each
secret, so nobody types version numbers by hand.
`service.py` defines the exact Production secret names. Give each runtime account accessor access to its selected secrets. Use TLS-verified pooled URLs for the two restricted Production roles. Production Rails sets `BILLIE_SHARED_STATE=postgresql`: rate limits and the cache live in `billie_cache_entries`, and Action Cable messages use LISTEN on the direct (non-pooler) Neon endpoint with NOTIFY through the pooler. `billie:release:check` refuses to start unless the runtime role has exactly the table privileges and can open that LISTEN session. Production Identity keeps its rate-limit windows in `identity.rate_limit_windows`. Both may therefore run three instances. A numbered `REDIS_URL` is still accepted for older images. Development may use process-local cache and Action Cable with a one-instance limit. Production starts with one request-billed minimum instance per service, and Development remains at zero.

```sh
BILLIE_RELEASE_APPROVAL="$approval_reference" \
BILLIE_CLOUD_RUN_SETTINGS="$settings_json" \
  ops/release.sh deploy "$release_commit"
# Optional overrides of the derived build-skip baselines (the commit each serving image was BUILT at):
#   BILLIE_CLOUD_RUN_RAILS_IMAGE_COMMIT=… BILLIE_CLOUD_RUN_IDENTITY_IMAGE_COMMIT=…
```

The command prepares the immutable digests and checks both private services with the operator's invoker token. For the first cutover, use the direct Cloud Run origins for private verification. Reconcile Production uploads, test authentication and mail, and approve public routing before exposing the candidate. The existing Render services and their routes remain available during this stage.

The owner can inspect the equivalent Production permission configuration without a database connection:

```sh
services/identity-api/.venv/bin/python ops/cloud-run/production_plan.py
```

The generated review transaction pins the Production marker and ends with ROLLBACK. Reconcile the plan with the actual release commit, deployed grants, schema history and backups. Production already has runtime roles from its Render release. Preserve those credentials and existing sessions. Review any future grants with the migrations that introduce their objects.

1. Keep the owner-controlled `ops/release.sh` gates for the approved commit, including preflight, recoverable backup, isolated restore rehearsal, and separately approved Production migrations. The deploy stage targets Cloud Run and refuses without `BILLIE_CLOUD_RUN_SETTINGS` (since 2026-12-05; Render is `deploy-render-fallback`). `ops/release.sh verify-deploy <commit>` re-checks a deployed release by identity without rolling anything out, and `ops/cloud-run/release_verify.py live` prints what serves now. The Development deploy command only accepts Development names.
2. Provision Production-only runtime identities, numbered secrets and durable storage under the approved change. Validate the private candidate, redirects, cookies, CORS, login/logout, verification email, uploads, FX freshness, rate limiting and live AI. Record image digests, original Cloudflare routing, the live Render revision and any writes made during the cutover window. A vendor-owned `.onrender.com` origin cannot be repointed through Cloudflare DNS.
3. The owner separately approves Production routing, domain changes, presentation minimum instances, Stable build/install and final acceptance. If one warm Rails instance is approved, set the service-level minimum to one for the presentation window and restore zero afterwards.
4. Before cutover, rollback consists of continuing to use Render. After an approved routing change, pause affected writes if consistency is uncertain. Restore the recorded Cloudflare origin/routing or the previously approved client endpoint. Confirm Render `/up` returns 200, the account API returns 401 without a token, and Identity, shared Redis, session revocation and uploads still work. Preserve new files and reconcile any writes. For a schema-compatible Cloud Run revision, the owner can instead restore its traffic allocation by the recorded revision name.
5. Database recovery is separate. Use the verified release backup/restore workflow and reconcile subsequent writes before any database switch. The Render fallback keeps its manual deployment policy and the session-key rollback fence. [Release workflow](../../docs/dual-mac/RELEASE_WORKFLOW.md) · [Render recovery](../../docs/audits/render-neon-release-runbook.md)

## Cost

A project-scoped monthly USD 50 budget emails default billing recipients on gross actual spend at 20%, 50% and 100%. The thresholds correspond to USD 10, 25 and 50 before credits. Budget notifications can arrive after usage. The owner supplied the USD 300 trial balance and February 4, 2027 expiry. Billing eligibility and credit application are determined by Google. [Budgets](https://docs.cloud.google.com/billing/docs/how-to/budgets)

Cloud Build reported 24.39 minutes from start to finish across 14 migration builds including unsuccessful attempts. At the default-pool e2-standard-2 list rate that is about USD 0.15. Eight sub-minute two-container benchmark executions account for roughly USD 0.02 of Job compute at the one-minute minimum. These estimates exclude the separate storage/TLS checks, storage, secrets, networking and any credits or free allowances. [Build rates](https://cloud.google.com/build/pricing) · [Job rates](https://cloud.google.com/run/pricing)

At Tier 1 on-demand rates, one 1-vCPU, 2-GiB request-billed Rails instance held idle at minimum one is approximately USD 0.027/hour, or USD 19.44 for 30 idle days. A fully active hour is approximately USD 0.1044 before requests, storage, egress, free allowances and credits. Build minutes, registry storage, secrets, Neon usage and external AI are separate. No warm minimum or billing-account upgrade was applied. [Cloud Run pricing](https://cloud.google.com/run/pricing) · [Build pricing](https://cloud.google.com/build/pricing)
