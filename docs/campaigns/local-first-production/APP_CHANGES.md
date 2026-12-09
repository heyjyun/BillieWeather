# Application changes for local-first Production (Rails + Identity)

Implements the app side of [FAILOVER_PROTOCOL.md](FAILOVER_PROTOCOL.md) §8 and §9. Everything is inert until the environment
asks for it, so today's Cloud Run Production and Development behave exactly as before. Nothing here touches Production resources.

## 1. Local Production database target

`BILLIE_DB_PROVIDER=local-production` (Rails `BillieDatabaseTarget.release_url!`, Identity `database_target.release_target`).
Accepted only when all hold:

| Check | Value |
| --- | --- |
| `BILLIE_DB_ENV` | `production`; not on Cloud Run (`K_SERVICE`, `CLOUD_RUN_JOB`) or Render |
| Host | `BILLIE_DB_HOST` is a Unix socket directory (absolute path) or `127.0.0.1`/`localhost`/`::1`, equal to the URL host |
| Port | the URL sets `port=` equal to `BILLIE_PROD_PG_PORT` (default `5433`); `PGPORT` unset or equal |
| Names | URL database == `BILLIE_DB_NAME`; `BILLIE_DB_TARGET_ID` 12-128 chars |
| Role | runtime URLs: `billie_rails_runtime` (Rails) / `billie_identity_runtime` (Identity); migrations: any owner |
| Marker | `BillieDatabaseTarget.verify!` / `verify_target`: the server's `billie_release.target` row must say `production` and `BILLIE_DB_TARGET_ID` (same mechanism as Neon, plus the runtime-privilege check) |

No `sslmode` is required (socket/loopback). Connections are direct: `BillieDatabasePooling.pooled?` is false for this provider unless
`BILLIE_DB_POOLED=1` forces it, so prepared statements and advisory locks stay on. The Neon Production rules (provider `neon`, the default)
are unchanged and Cloud Run keeps using Neon. Example runtime URL:
`postgresql://billie_rails_runtime@/billie_production?host=$BASE/run&port=5433`.

Development and tests refuse the Production port: `local!` (Rails) and `local_target` (Identity) raise if the URL port, `PGPORT` or
`DATABASE_PORT` equals `BILLIE_PROD_PG_PORT` or 5433, whatever the host. The Neon-endpoint refusal is unchanged.

## 2. Read-only standby

Rails: `lib/billie_standby.rb` (Rack middleware right behind `BillieOriginGuard`), Identity: `identity_api/standby.py` (ASGI, just inside
`OriginGuardMiddleware`). Modes:

| Mode | When |
| --- | --- |
| readonly | `BILLIE_STANDBY_MODE=readonly` (whole process, header cannot override); or trusted `x-billie-standby: readonly`; or `BILLIE_STANDBY_ROLE=standby` without a trusted `write` header carrying a valid epoch |
| write | trusted `x-billie-standby: write` + `x-billie-epoch` (positive integer); writes are fenced (§3) |
| normal | otherwise (local Production, Development, today's Cloud Run) |

Header trust: the origin guards always delete `x-billie-standby`, `x-billie-epoch`, `x-billie-writer`, `x-billie-standby-age-seconds` from
the request and publish them (`env["billie.edge"]` / `scope["billie_edge"]`) only for a request that carried a valid `x-billie-origin-auth`.
With no origin secret configured nothing is trusted, so only `BILLIE_STANDBY_MODE` works (Mac maintenance).

Read-only behaviour:
- Rails refuses anything except GET/HEAD/OPTIONS (and WebSocket upgrades) with `503`, `Retry-After: 300`, JSON
  `{"error":"standby_readonly","message":...,"retry_after":300}` for `/api/`, `/v1/`, `Accept`/`Content-Type` JSON and XHR; a small HTML page otherwise.
- **Database-level enforcement (GETs that write).** Allowed requests run with `BillieWriteFence.with_readonly`: the adapter issues `SET TRANSACTION READ ONLY`
  right after every `BEGIN` (transaction-scoped, so it cannot leak through the Neon pooler), and Identity does the same in `Database.transaction()`.
**ActionCable:** a socket records the epoch it was opened under (`Connection#billie_fence_epoch`, from the trusted edge headers). `ApplicationCable::Channel#perform_action`
runs every action with that epoch (fenced like HTTP writes; a fenced action closes the socket, `reconnect: false`), and a periodic check (every 30 s while subscribed)
re-reads the fence and closes the socket as soon as the epoch no longer belongs to Cloud (fails closed on any database error). Sockets cannot be opened in read-only mode.
**Jobs:** with `BILLIE_STANDBY_ROLE=standby` the job guard (§4) is required, so a Cloud Run job refuses unless it is given `BILLIE_JOB_EPOCH` and `BILLIE_JOB_FENCE=1`
and the fence row says `cloud` owns that epoch. HTTP (Rails, Identity), cable and jobs are therefore all fenced once this code and `fence.sql` are deployed; the
Worker comment "fenced in Neon by epoch" is true only from then on. Combined with
  `while_preventing_writes`, OAuth callbacks, e-mail confirmation links, `UserSession#touch_use`, Doorkeeper authorize-code issuance and any other GET that writes
  fail instead of committing; `ApplicationController` (and the middleware) answer 503 "Changes are paused" with the standby message and `Retry-After`.
- Allowed requests run inside `ActiveRecord::Base.while_preventing_writes`; a GET that tries to write raises `ReadOnlyError`, mapped to 503
  (`UserSession#touch_use`, the one known write on authenticated GETs, rescues it and skips). With `BILLIE_STANDBY_MODE=readonly` and a direct (non-pooled)
  connection, sessions also get `SET default_transaction_read_only = on` (skipped behind a pooler, where it would leak to other clients).
- HTML layouts (`layouts/billie`, partial `shared/_billie_standby_banner`) show: "BillieWeather is running on its standby copy; data may be up to N
  minutes old; changes are paused." N = ceil(`x-billie-standby-age-seconds` / 60); without the header "data may be out of date".
- Background writers: the Puma FX and valuation threads skip every iteration unless `BillieStandby.background_writes_allowed?` (no read-only mode, no standby
  role) and the job lease allows (§4); `ApplicationJob` aborts jobs when `BILLIE_STANDBY_MODE=readonly`; jobs run inline in the request, so
  `while_preventing_writes` covers them. Cloud Run still skips the thread entirely (`K_SERVICE`).
- Sign-in: Devise sign-in, registration, password reset and token endpoints are POSTs and **are refused** in read-only (they write `user_sessions`,
  login events, failed-attempt counters). Users with a live session cookie keep reading. The refusal body is the standby message above.
- Identity API: every `POST` (registration, verify/resend/cancel, Google flows, assertion) writes (`rate_limit_windows`, registrations, `oauth_flows`, `users`), so all are
  refused with the same 503 JSON, and so is `GET /v1/google/callback` (records the flow). `/health` and `/v1/config` stay available.
- No mail is sent: every mailer is reached from a refused write.

## 3. Neon write fence (write mode)

DDL: `ops/local-production/sync/fence.sql` (**not a migration**: `db/schema.rb` is claimed by another campaign and a migration would also create the
table on local Production and put it in the replication stream). Apply to the Neon standby only, as the owner role: `psql "$NEON_OWNER_URL" -v ON_ERROR_STOP=1 -f ops/local-production/sync/fence.sql`.
It creates `billie_release.write_fence(id=1 row: epoch bigint, writer 'local'|'cloud'|'none', updated_at)` and grants the runtime role SELECT, UPDATE only.
`neon_sync.py` excludes the table from its schema fingerprint (`STANDBY_ONLY`), and it is not in the local publication, so the sync can neither trip the drift
gate nor overwrite it. Apply it before the first failover-write drill; a request in write mode with no table fails closed (503).

Per request in write mode (non-GET/HEAD/OPTIONS), `BillieWriteFence.with_epoch` sets the epoch; the PostgreSQL adapter hook runs right after `BEGIN`
of every real transaction: `SELECT epoch, writer ... WHERE id = 1 FOR SHARE`; a newer request epoch first claims the row (`UPDATE ... WHERE epoch < req`);
the transaction is rolled back and the request answered `503 {"error":"write_fenced"}` unless `epoch == request epoch AND writer = 'cloud'`. The Mac's bump
(`UPDATE ... SET epoch = answer.epoch, writer = 'none'`) waits for in-flight transactions holding the share lock, and every later cloud transaction aborts.
Identity does the same in `Database.transaction()`. Cost: one indexed single-row query per write transaction, nothing otherwise.
Limits: a write statement outside any transaction (`update_all` etc.) is checked immediately before it runs (ms race); Identity's autocommit rate-limit counters
are not fenced (counters only).

## 4. Scheduled jobs on local Production

Cloud Scheduler runs these as Cloud Run Jobs; on the Mac the agent runs them with the commands below (cwd = `releases/current`, `RAILS_ENV=production`, service
env from `secrets/*.env`, runtime `DATABASE_URL` for `billie_rails_runtime` / `billie_identity_runtime`). Schedules (UTC, from `docs/operations/SCHEDULED_JOBS.md`):

| Task | Schedule | Command |
| --- | --- | --- |
| fx | `7 * * * *` | `bundle exec rake billie:job:guard billie:release:check finance:fx_sync_batch` |
| privacy retention | `41 9 * * *` | `bundle exec rake billie:job:guard billie:release:check billie:privacy:cleanup` |
| command retention | `41 4 * * *` | `bundle exec rake billie:job:guard billie:release:check billie:command:retention` |
| insight outcomes | `17 * * * *` | `bundle exec rake billie:job:guard billie:release:check finance:insight_outcomes_sweep` |
| receivables sweep | daily | `bundle exec rake billie:job:guard billie:release:check finance:receivables_sweep` |
| identity retention | `23 * * * *` | `BILLIE_RELEASE_APPROVAL=scheduled-identity-retention $IDENTITY_VENV/bin/python -m identity_api.maintenance --apply` (identity env, cwd `services/identity-api`) |

`finance:fx_sync_batch` also runs continuously in Puma's FX thread (K_SERVICE unset); with the lease below it pauses automatically when the Mac loses ownership,
so the hourly rake task is only needed if the owner turns the thread off. Learning sweeps (`billie-prod-learning`, `billie-prod-forecast-learning`) follow the same
pattern with their existing rake tasks.

Guard contract (`lib/billie_job_guard.rb`, `rake billie:job:guard`, `identity_api/job_guard.py`; owner decision D4, 2026-12-09):
- Required when `BILLIE_DB_PROVIDER=local-production` or any of `BILLIE_JOB_EPOCH`, `BILLIE_JOB_LEASE_FILE`, `BILLIE_JOB_FENCE` is set (or, for the
  job guard itself, `BILLIE_STANDBY_ROLE=standby`). Fails closed.
- `BILLIE_JOB_EPOCH=<n>`: the ownership epoch the job was started under. Mandatory. A job needs `lease.epoch == n`. Long-running services (run-service sets
  `BILLIE_JOB_EPOCH_MODE=min` and a floor read from the current lease, else 1) accept `lease.epoch >= n`, so a failback to a newer epoch needs no restart; an older epoch is
  always refused.
- **Local: `BILLIE_JOB_LEASE_FILE=<path>`** (`$BASE/state/job-lease.json`), written by the agent (`agent/billie_agent/jobs.py`, user `_billiepg`, mode 0644, atomic temp + fsync + rename +
  directory fsync) on every scheduler tick (about every 2 s, immediately when the epoch changes) and invalidated (signed `writable:false, writer:"none"`) the moment the gate closes, the
  fence closes, the lease is lost or the agent stops. The service account can read but not write it:
  `{"v":1,"epoch":7,"writer":"local","writable":true,"issued_ms":..,"valid_until_ms":..,"lease_expires_at":<s>,"reason":"","sig":"hmac-sha256:<hex>"}`.
  `valid_until = wall now + (monotonic lease remaining - fence lead - 5 s margin)`, capped at 600 s, so a wall-clock step cannot extend the lease. `sig` covers
  `"BILLIE-JOB-LEASE-V1\n<epoch>\n<writer>\n<true|false>\n<valid_until_ms>\n<issued_ms>"`; HMAC-SHA256 with the key in `$BASE/secrets/job-lease-key` (passed to services as
  `BILLIE_JOB_LEASE_KEY_FILE`, or `BILLIE_JOB_LEASE_KEY`), else a plain `sha256:` integrity field. When the reader has a key an unkeyed file is refused, and a keyed file is
  refused by a reader without the key. Readers refuse: bad signature, wrong epoch, `writer != local`, `writable != true`, expired, **issued in the future** (clock skew > 5 s), **stale**
  (`now - issued > 60 s`, the agent stopped refreshing), **implausible validity** (> 900 s), not a regular file, group/other-writable, unreadable. Rails, Identity and the agent writer share
  signature vectors in their tests. The agent's older `state/write-gate.json` is not accepted any more (unsigned).
- **Cloud: `BILLIE_JOB_FENCE=1`** instead; `billie_release.write_fence` must say `epoch == BILLIE_JOB_EPOCH` and `writer == 'cloud'`. Mutually exclusive with the lease file. Every transaction of an
  enforcing Cloud job re-reads the row `FOR SHARE` right after BEGIN (Rails `BillieJobGuard::Adapter`, Identity `Database.transaction`), so the Mac's epoch bump waits for it and every later transaction
  aborts. A refused Cloud job (no epoch, other epoch, writer local/none, no fence table, Neon unreachable) prints the reason and **exits 0 with no side effects**; a refused local job fails (rake aborts, Identity exits 3).
  A job never claims the fence row (only the request path with a coordinator-granted epoch does).
- In both modes the database must accept writes (`pg_is_in_recovery()` false and `transaction_read_only = off`).
- **Re-checks after the start.** `rake billie:job:guard` ends by `BillieJobGuard.enforce!`; ApplicationJob runs every job in `BillieJobGuard.guarded_perform` (the job is not performed if the lease does
  not hold, then runs with enforcement on); the Puma FX and valuation threads are enforced for life. While enforced, `BillieJobGuard::Adapter#commit_db_transaction` re-reads the lease immediately before
  every outer COMMIT, rolls back and raises `Refused` if it is gone (expiry mid-job aborts without commit); Identity does the same in `Database.transaction()` once `job_guard.enforce()` ran
  (`identity_api.maintenance` does). Savepoints do not commit and are not checked.
- **External side effects** are refused with the same check (`BillieJobGuard.guard_side_effect!`, `job_guard.guard_side_effect`) when enforced: Postmark e-mail (`BilliePostmarkDelivery#deliver!`, Identity
  `PostmarkMailer.send`), every AI provider request (`Ai::Adapters::Base#connection`), the forecast service call (`Finance::BillieForecastClient`). Not guarded, and why: `GoogleIdTokenVerifier` and Identity's
  Google calls only read public keys / exchange a user's own code (no Production state, only reached from user-initiated requests that the database fence already refuses); nothing sends webhooks. A request
  already inside a provider call when the lease is lost cannot be recalled (the call is one HTTP round trip), but its result cannot be committed.
- run-service exports `BILLIE_JOB_LEASE_FILE`, `BILLIE_JOB_EPOCH` (floor), `BILLIE_JOB_EPOCH_MODE=min` and `BILLIE_JOB_LEASE_KEY_FILE` to `rails`, `identity`, `worker`, `scheduler` and `ocr`
  (`BILLIE_JOB_LEASE=off` skips it for a scratch trial without the agent). `services.d/job` runs fx, identity-retention, privacy-retention, command-retention, insight-outcomes and
  receivables-sweep, each behind `billie:job:guard` (Identity: its own guard).
- Long jobs may also call `BillieJobGuard.still_owner!(ENV)` explicitly (re-reads the file; no database round trip).
- Puma threads need only `BILLIE_JOB_LEASE_FILE`: with `local-production` and no/invalid lease they do nothing.

**Cloud Run Jobs** (`ops/cloud-run/scheduled_jobs.py`, `fx_job.py` for Production): rendered with `BILLIE_JOB_FENCE=1`, `rake billie:job:guard` first, and no `BILLIE_JOB_*` inherited from the live service. The scheduler
wrapper must pass `BILLIE_JOB_EPOCH=<epoch from the coordinator status>` per execution (`gcloud run jobs execute --update-env-vars`); without it the job exits 0 and does nothing. The Cloud Scheduler triggers
stay PAUSED and nothing was deployed: re-rendering and deploying these job bodies against today's Production (no fence table yet, `writer` not `cloud`) makes them no-ops until the failover fence exists.
Not covered: jobs created by hand outside these renderers.

## Tests
Rails: `RAILS_ENV=test bin/rails test test/lib/billie_database_target_test.rb test/lib/billie_database_pooling_test.rb test/lib/billie_origin_guard_test.rb test/lib/billie_standby_test.rb test/lib/billie_job_guard_test.rb`. Job lease: `services/identity-api/.venv/bin/python -m unittest ops.local-production.tests.test_job_lease` (run as `python3 ops/local-production/tests/test_job_lease.py`), identity `tests/test_job_guard.py`, `ops/cloud-run/test_scheduled_jobs.py`.
Identity: `IDENTITY_TEST_DATABASE_URL=postgresql://localhost/<name>_test services/identity-api/.venv/bin/python -m pytest services/identity-api/tests` (`test_standby.py`, `test_database_target.py`).
Sync: `services/identity-api/.venv/bin/python -m pytest ops/local-production/sync/test_neon_sync.py` (includes the standby-only fence table case).
