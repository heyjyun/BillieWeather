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

Guard contract (`lib/billie_job_guard.rb`, `rake billie:job:guard`, `identity_api/job_guard.py`; identity exits 3 when refused, rake aborts):
- Required when `BILLIE_DB_PROVIDER=local-production` or any of `BILLIE_JOB_EPOCH`, `BILLIE_JOB_LEASE_FILE`, `BILLIE_JOB_FENCE` is set. Fails closed.
- `BILLIE_JOB_EPOCH=<n>`: the ownership epoch the agent holds. Mandatory.
- Local: `BILLIE_JOB_LEASE_FILE=<path>`, a JSON file the agent rewrites atomically (rename), mode 0644 or stricter, not world-writable:
  `{"epoch": 7, "writer": "local", "writable": true, "lease_expires_at": 1765300000}` (Unix seconds or ISO 8601). The job runs only if
  `epoch == BILLIE_JOB_EPOCH`, `writer == "local"`, `writable == true` and the lease is unexpired. The agent sets `writable:false` when it seals/loses ownership.
- Cloud (future scheduler work): `BILLIE_JOB_FENCE=1` instead; `billie_release.write_fence` must say `epoch == BILLIE_JOB_EPOCH` and `writer == 'cloud'`.
  Mutually exclusive with the lease file.
- In both modes the database must accept writes (`pg_is_in_recovery()` false and `transaction_read_only = off`).
- Long jobs may call `BillieJobGuard.still_owner!(ENV)` before each commit (re-reads the lease file; no DB round trip).
- Puma threads need only `BILLIE_JOB_LEASE_FILE` (no epoch): with `local-production` and no lease file they do nothing.

Left for the scheduler workstream: Cloud Run Jobs (`ops/cloud-run/scheduled_jobs.py`) do not set `BILLIE_JOB_EPOCH`/`BILLIE_JOB_FENCE` yet; until they do, the PAUSED
Cloud Scheduler triggers (FAILOVER_PROTOCOL §9) are the only cloud-side control. Add `BILLIE_JOB_FENCE=1` and a wrapper passing the epoch from `GET status` then.

## Tests
Rails: `RAILS_ENV=test bin/rails test test/lib/billie_database_target_test.rb test/lib/billie_database_pooling_test.rb test/lib/billie_origin_guard_test.rb test/lib/billie_standby_test.rb test/lib/billie_job_guard_test.rb`.
Identity: `IDENTITY_TEST_DATABASE_URL=postgresql://localhost/<name>_test services/identity-api/.venv/bin/python -m pytest services/identity-api/tests` (`test_standby.py`, `test_database_target.py`).
Sync: `services/identity-api/.venv/bin/python -m pytest ops/local-production/sync/test_neon_sync.py` (includes the standby-only fence table case).
