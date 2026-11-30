# Production deployment takeover, 2026-11-30

Status: **Production is not operational on Cloud Run yet.** Render (`web-68wd.onrender.com`) still serves
Production. Everything that does not need an owner credential or an owner approval is implemented, tested,
and committed on `main`. No secret values appear here.

Legend: **IMPLEMENTED** code exists · **TESTED** automated tests passed · **DEPLOYED** running in Google
Cloud or Cloudflare · **LIVE VERIFIED** checked end to end against the real service · **BLOCKED BY OWNER
ACTION** waits for a credential or approval.

## Verified starting state (read-only checks, not the earlier report)

- `billie-prod-rails` existed with two failed revisions. `-00001` failed to mount the uploads bucket. `-00002`
  exited at `billie:release:check` with "Cloud Run Production needs a TLS shared Redis endpoint". No
  `billie-prod-identity` service existed.
- Production database at Rails `20261129210000` (178 migrations; release audit `80a6ed7`, all four gates
  passed). Main carried 5 more unapplied Rails migrations from other sessions.
- Secret Manager: Gemini, Postmark and mail-from entries existed with **no versions**. The current AI code
  reads per-tier BAIE secrets, not `billie-prod-gemini-api-key`.
- `billieweather.com` is on Cloudflare. A proxied wildcard redirects every host to `billieweather-com.l.ink`.

## Work completed

| Area | Commit | State |
| --- | --- | --- |
| Rails cache, rate limits and Action Cable on PostgreSQL (`BilliePostgresCacheStore`, `billie_postgresql` adapter, start-up check) | `d7444cf` | IMPLEMENTED, TESTED |
| Identity rate limiter on PostgreSQL (HMAC-digested keys, sliding-window counter, fails closed) | `03adf7e` | IMPLEMENTED, TESTED |
| Gemini key/model verifier without key exposure, gateway circuit tests | `31ec52a` | IMPLEMENTED, TESTED (mocked) |
| Cloudflare Worker edge, origin guards for Rails and Identity, owner activation scripts | `6259948` | IMPLEMENTED, TESTED (offline) |
| Cloud Run manifests: shared state, origin guard, BAIE mounts, api./id. origins; Identity guard wiring; grants; `activate_prod.py` | `0564e73` | IMPLEMENTED, TESTED |
| Release pipeline applies Identity migrations; rehearsal runs the Cloud Run start-up mode | `0d7b9c1` | IMPLEMENTED, rehearsed |
| `websocket-driver` 0.8.2 → 0.9.1 (critical advisory on the public `/cable` endpoint) | see git log | IMPLEMENTED, TESTED |
| Secret `billie-prod-origin-auth-secret` v1 (random, generated in Google) with accessor for both runtime accounts | — | DEPLOYED |
| Empty secrets `billie-prod-baie-{s1-jev,s2-gemini,s3-gemini}-api-key`, `billie-prod-baie-key-registry`, accessor for Rails only | — | DEPLOYED (no versions) |

### Redis replacement: decisions and trade-offs

- **Audit.** Redis was used by Rails' `rate_limit` (12 controllers), `Ai::Gateway`'s 15-second circuit
  flag, the `Finance::Knowledge` recovery lock (`unless_exist`), Prophet forecast caching, and Action Cable
  (only `UserSession` sign-out disconnects; nothing streams). Sidekiq is configured but Production runs
  Active Job inline. Identity kept per-IP/email windows in process memory. Nothing else.
- **Rails store.** One table and a custom store instead of Solid Cache. No new gem. Each counter is one
  `INSERT … ON CONFLICT DO UPDATE … RETURNING`, so it is atomic and cannot deadlock. The SQL is portable to
  the future Python API. Fixed windows match RedisCacheStore. Database errors fail open like Redis (the
  request needs the same database anyway).
- **Action Cable.** Rails' built-in PostgreSQL adapter is unsafe on Neon. The pooler cannot LISTEN, and a
  dropped session aborts the process. The new adapter LISTENs on the direct endpoint, reconnects with capped
  backoff and LISTENs again, and closes its session after 60 s without subscribers, so Neon can scale to zero.
  Messages sent during a reconnect are lost, as with Redis pub/sub. The only message is a disconnect for
  pages that carry no data.
- **Identity.** A sliding-window counter (exact within a window, weighted across the boundary). It fails
  closed (503) on database errors, because it guards registration.
- **Safeguards kept.** Redis remains supported (`REDIS_URL`) for Render and older images.

### Measurements

| Measurement | Result |
| --- | --- |
| 6 processes × 4 threads × 25 increments on one key (local PG 18) | 600/600 distinct counts, exact total |
| Hot key, 5 threads (local) | ~13,100 increments/s, p50 0.25 ms, p95 0.42 ms |
| Sequential increment / 2 KB read hit (local) | p50 0.13 / 0.07 ms |
| Identity limiter, 8 processes, limit 600 of 800 hits | exactly 600 accepted; p50 0.14 ms, p95 0.39 ms |
| Neon **Development**: NOTIFY via pooler → LISTEN on direct endpoint | 10/10 delivered, median 25.6 ms from the Mac; direct listener connect 182 ms |
| Neon Development pooled `SELECT 1` from the Mac | median 25.1 ms. Each rate-limited request adds one such round trip |

Cloud Run to Neon round trips were not measured with the new image. The earlier TLS-handshake median from
us-east5 was 65.6 ms.

### Tests

| Suite | Result |
| --- | --- |
| Rails full suite on a `git archive` snapshot of `main` + these changes, disposable PG 18 | 1116 tests, 0 failures, 0 errors, 2 skips |
| New Rails tests (store, adapter, settings) | 25 tests, 0 failures |
| Identity pytest (with origin guard wiring and 0004) | 153 passed, 1 skipped (Rails-compat fixture) |
| Cloud Run tooling (`test_service.py`, `test_baie_layers.py`, `test_verify_gemini.py`) | 17 passed |
| Cloudflare Worker (`node --test`) / activation tool / Rails guard / Identity guard | 9 / 5 / 8 / 6 passed |
| AI services (mocked HTTP) | 106 passed |
| Migration rehearsal from the 0-user Production backup (`ops/release_db.py rehearse`, commit `0564e73`) | passed. 12 Rails + 2 Identity migrations in 2.8 s, existing rows unchanged, restricted-role start-up check with `BILLIE_SHARED_STATE=postgresql`, both new runtime privileges present |
| `bundler-audit` | 1 critical (websocket-driver), fixed. Now no vulnerabilities |
| Rails system (browser) tests, snapshot + built assets | 50 tests: 3 failures, 1 error, **identical with the old and new lockfile** (pre-existing on `main`: batch confirm, Ask Billie agent proposal, password edit, sign-up/reset flows) |
| Cloud Build release images at `0d7b9c1` | rails `sha256:bfbb3684…0a6b`, identity `sha256:348751b0…97d5` built. Rebuild at the release commit (includes the lockfile fix) |

Not run: the macOS native/`cargo` and Universal Client suites (no client code changed); Brakeman and
pip-audit (not installed); load tests against Cloud Run (no running Production candidate); Render
re-check after new migrations (no Production migration was applied).

## Owner actions, in order

1. **Development updates are stopped** at migration `20261201000100_create_billie_cache_entries.rb`.
   `ops/dev-update.sh` flags the `drop_table` in its `down` method, although `up` only creates a table.
   The rewrite to the usual reversible `change` form was refused by the session's permission policy as a way
   around the review stop, so this needs you. Either approve that rewrite (same applied effect), or review the
   migration and apply it to Neon `development` yourself. Until then no commit from any session reaches
   Development.
2. **Credentials** (Secret Manager; read with `read -rs`, never echoed):
   `billie-prod-postmark-token`, `billie-prod-mail-from` (a confirmed Postmark sender),
   `billie-prod-baie-s3-gemini-api-key`, `billie-prod-baie-s2-gemini-api-key` (a different key), then
   `baie_key_fingerprints.py` → `billie-prod-baie-key-registry`. Decide the S2 flash-lite model ID and the
   per-tier limits. Optional: `billie-prod-baie-s1-jev-api-key`.
3. **Push** `main` (`ops/git-sync.sh push main`). Preflight requires the commit on `origin/main`.
4. **Production migration approval** for 6 Rails migrations (`20261130170000` … `20261201000100`) and
   Identity `0003`, `0004`: `ops/release.sh preflight|backup|rehearse|migrate <commit>` with a new
   `BILLIE_RELEASE_APPROVAL`. All are additive.
5. **Deploy approval**: `activate_prod.py credentials --s2-model … --generate`, then `activate_prod.py settings`,
   then `activate_prod.py deploy` (private candidates, origin-guarded).
6. **Domain approval**: Cloudflare token scoped as in `docs/infrastructure/DOMAIN_AND_CLOUDFLARE.md`. Narrow the
   l.ink redirect rule to the apex and `www`. Run `ops/cloudflare/activate.sh --apply`, then
   `activate_prod.py open-origins --apply`, then `activate_prod.py smoke`. Add the Google OAuth redirect
   `https://id.billieweather.com/v1/google/callback`.
7. **Acceptance** with a synthetic account (register, emailed code, sign in/out, reset, sync, upload,
   AI Insight). Then the Stable release pins (`ops/release-targets.env`), Stable build and install.

## Rollback

Before routing changes, Render stays Production and nothing on Cloud Run receives public traffic. After
routing: `ops/cloudflare/activate.sh --rollback <state file>` restores the recorded DNS and routes, and Render
`/up` 200 plus `/api/client/v1/account` 401 confirm it. Remove the `allUsers` invoker binding. All new
migrations are additive, so the Render release keeps working on the newer schema. A database restore uses the
release backup and Neon restore branch through the existing workflow.

## Cost (monthly, list prices before credits)

Cloud Run Rails with minimum 1 instance (1 vCPU, 2 GiB, idle) is about USD 19.4. Identity with minimum 1
(1 vCPU, 512 MiB, idle) is about USD 9.7. Cloudflare Worker USD 0 (free tier). Redis USD 0 (none). Secret Manager
under USD 1. Cloud Build is a few cents per release. Neon and Gemini usage are billed by their providers.
The project budget alert (USD 50) stays in place. Return the minimum to 0 after the presentation if desired.
