# Performance campaign closure (2026-12-08)

Labels: VERIFIED = ran it or read it (evidence cited); ASSUMPTION = not run here.
Session claude-1aaecdfc-env. No Neon, Production, Stable app, :3000/:8100 or app bundle was touched.

## 1. Environment fixes (VERIFIED, all reproduced this session)

Scratch PostgreSQL 18 cluster and Redis on free ports (the machine's own PG on :5432 was not used):

    S=<scratch dir>; B=/opt/homebrew/opt/postgresql@18/bin
    $B/initdb -D $S/pgdata -U billie --auth=trust
    $B/pg_ctl -D $S/pgdata -o "-p 55432 -k $S -c listen_addresses=127.0.0.1 -c max_connections=200" -l $S/pg.log -w start
    redis-server --port 56379 --save '' --daemonize yes --dir $S
    # Yarn: corepack shim for the pinned Node (Homebrew node 26 has no corepack)
    mise exec node@24.15.0 -- corepack enable --install-directory $S/bin
    # shell environment for every Rails command
    eval "$(mise env -s bash)"
    export PATH=$HOME/.local/share/mise/installs/node/24.15.0/bin:$S/bin:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
    export RAILS_ENV=test DATABASE_HOST=127.0.0.1 DATABASE_PORT=55432 DATABASE_USERNAME=billie REDIS_URL=redis://127.0.0.1:56379/1
    bin/rails db:test:prepare && bin/rails test

database.yml honours DATABASE_HOST/PORT/USERNAME (lines 21-23); the test database is named
untitled_application_test_<checkout dir> plus TEST_ENV_NUMBER. `bin/rails test` (full) runs test:prepare ->
javascript:build -> `yarn install`, which is what failed with "Yarn not found" until the corepack shim was on PATH.
Redis is read from REDIS_URL (config/cable.yml:4,18, config/initializers/redis.rb:2).
Browser tests: `BROWSER_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" bin/rails test:system`
(Selenium found a driver by itself; no cuprite in Gemfile.lock).

## 2. Test results

The "2 need Redis" tests (VERIFIED): test/channels/redis_subscription_adapter_test.rb and the Redis-related
channel/cable tests (test/channels, test/lib/billie_cable_postgresql_test.rb). With Redis up:
`test/channels test/lib/billie_cable_postgresql_test.rb test/lib/billie_query_pipeline_test.rb test/performance/query_budget_test.rb`
= 17 tests, 115 assertions, 0 failures.

| Suite | Result |
| --- | --- |
| Rails full (`bin/rails test`, excludes test/system) | 3738 tests, 240533 assertions, 2 failures, 0 errors, 3 skips |
| Universal client `tsc --noEmit` (node 24.15.0) | clean |
| Universal client `vitest run` | 346 files passed + 4 skipped; 3815 tests passed, 22 skipped, 0 failed |
| `cargo test` (src-tauri) | 73 passed (69 + 4), 0 failed |
| Rails system (`bin/rails test:system`) | 64 tests, 628 assertions, 0 failures, 1 error, 2 skips |

Commit basis: the full Rails run started when HEAD was bb2fd343 with other sessions' uncommitted edits in the
working tree (statements controller/views); HEAD moved during the run (now 8430f29a). Counts were therefore taken on
bb2fd343 + a dirty tree, not a clean commit.

Failures and diagnosis:
1. FinanceAccountBalancesTest:84 and StatementsHtmlSizeTest:65 (VERIFIED): overlapped another session's
   uncommitted statements pagination edits (redirect to `?statement=ID#statement-ID`). Resolved by 7ea6ec69
   (ancestor of HEAD). Re-run on current main: test/integration/finance_account_balances_test.rb +
   statements_html_size_test.rb = 17 tests, 0 failures (coordinator reports 28 with its file set). Not environment, not a product bug.
2. SidebarAppearanceTest (system) ElementClickInterceptedError (resize handle overlays the hide button): flaky;
   passes alone (1 test, 13 assertions, 0 failures). Diagnosis: layout/timing flake in a headed-browser test, not environment-related Redis/DB. Possible real UI overlap at (225,36); worth a look by the sidebar owner.
Skips (3, VERIFIED by name): AbilityTest team-member destroy (ability.rb:22), Finance::BudgetLifecycleTest apply_due
(needs the budget-engine migrations from docs/handoff), one more.

## 3. Omitted suites
- test/system: omitted by `bin/rails test`; run here, result above. test/system/release_gates/hydration_test.rb alone: 6 tests, 0 failures (VERIFIED).
- test/performance/page_benchmark.rb: NOT run (by instruction). query_budget_test.rb runs in the normal suite (VERIFIED).
- test/system/super_scaffolding: part of test:system; skipped tests inside are conditional on Gemfile contents (ASSUMPTION about which 2 skipped).
- Knapsack/parallel CI modes not used.

## 4. Pipeline review (lib/billie_query_pipeline.rb; all read, VERIFIED unless noted)
Sound as designed:
- Unnamed extended protocol only (`send_query_params`, line 121): no named prepared statements, so it is compatible with transaction pooling. Results are stored only after all statements succeed (line 75); a failure leaves the cache untouched (test lines 186-197 pass).
- All statements before one `pipeline_sync` run as one implicit transaction: one consistent snapshot, and any failing statement fails the whole batch (then fallback).
- Transaction detection `usable?` (91-95) uses AR's `open_transactions`, which counts lazy unmaterialized transactions; refuses all open transactions except the non-joinable test one.
- Timeout: `next_result` (146-154) with deadline; TimedOut forces reconnect and weight FAILURE_LIMIT so one timeout pauses batching 600 s (82). Mutex guards the counters (55,77,157); reads of `paused_until` are unlocked (fine on MRI).
Findings (none changes returned data):
- F1 (lines 91-95): a transaction opened with raw SQL (`execute("BEGIN")`) is invisible to `open_transactions`; a failing batch then aborts it. REPRO (ran it): `c.execute("BEGIN"); BillieQueryPipeline.warm(sql("SELECT 1"), sql("SELECT 1/0"))` -> next query raises PG::InFailedSqlTransaction. No app code does raw BEGIN (grep app/lib/config). Low.
- F2 (lines 121-122): no deadline during the send phase; libpq blocking send of up to 40 statements could deadlock with large result sets only if the unsent queries exceed the socket buffers (hundreds of KB). ASSUMPTION, theoretical.
- F3 (line 167-174): `drain` uses blocking `get_result` without deadline on the non-timeout error path. ASSUMPTION it can hang only if the pooler stalls.
- F4 (line 35, TIMEOUT 15 s): a black-holing path stalls one request up to 15 s before falling back; later requests are fine (paused).
- F5 (config/database.yml:30-31, 83-84): `prepared_statements: false` and `advisory_locks: false` are set only when DATABASE_URL contains `-pooler.` (Neon naming), and only for development/production. Any other pooled host name silently keeps named prepared statements. The pipeline itself is unaffected; ordinary queries are (see section 5, mode B).
- F6: `warm_page_queries` (app/controllers/finance/base_controller.rb:154-159) rescues everything and only GET/HEAD; the pipeline internally rescues too, so double protection; when skipped inside an app-opened transaction the page just costs more round trips (caught by query_budget_test).
- F7: relies on AR 8.1.4.1 internals (to_sql_and_binds, preprocess_query, type_casted_binds, cast_result, @lock, verified!); pinned by the tests, which pass.

## 5. Local PgBouncer result (local PgBouncer 1.26.1, pool_mode=transaction, default_pool_size=5; NOT Neon's pooler)
Test DB on a scratch cluster behind PgBouncer, `$S/pgb.ini`: `* = host=127.0.0.1 port=55432`, `listen_port=56432`, auth_type=trust, `pool_mode=transaction`.
| Mode | billie_query_pipeline_test + query_budget_test | Standalone script (single, 12 threads x 20 rounds, failing statement, 0.3 s timeout) |
| --- | --- | --- |
| A. max_prepared_statements=200, default prepared_statements | 12 tests, 104 assertions, 0 failures | pipelining WORKS: every warm sent 2 statements (240/240), 241 Pipeline notifications, 0 errors, 0 pauses; failing batch fell back and connection stayed usable; timeout paused batching and replaced connection |
| B. max_prepared_statements=0, prepared_statements=false (what `-pooler.` config does) | 12 tests, 0 failures | same results as A |
| C. max_prepared_statements=0, default prepared_statements=true (misconfiguration) | 1 error: PG::DuplicatePstatement "a1" already exists (ordinary Active Record query, test line 11) | script passes only because it uses bind-less SQL |
Conclusion: pipelined unnamed statements work through transaction pooling and never error; mode C shows why the prepared_statements=false guard is mandatory and why F5 matters. Script: written ad hoc in scratch (loops BillieQueryPipeline.warm in threads, compares cached values); not committed.

## 6. Neon verification (BLOCKED BY OWNER ACTION: no .env.local / Neon development credentials on this Mac)
Once credentials exist: start Development against the Neon `development` branch through the pooled URL (host contains `-pooler.`), sign in, load /app/accounts twice, and in log/development.log expect one `Pipeline (N ms) /* pipeline: N statements in one round trip ... */` line per page and NO `[BillieQueryPipeline] skipped` or `paused for` lines. Then run `bin/rails test test/lib/billie_query_pipeline_test.rb test/performance/query_budget_test.rb` with the test DB URL pointed at a scratch Neon branch (never production). Run `ops/dev-update.sh status` first; do not hand-restart :3000/:8100.

## 7. Escalation candidates (not fixed)
1. Session-level advisory lock under transaction pooling: app/services/billie_command/observability/retention.rb:34,51 uses `pg_try_advisory_lock` / `pg_advisory_unlock` on a pooled connection; lock and unlock can run on different server connections, leaking the lock or never acquiring it. Repro: via PgBouncer with several server connections, run lock and unlock as separate autocommit statements. ASSUMPTION (not reproduced; local pool reuses one server connection). Other advisory uses are `pg_advisory_xact_lock` (safe).
2. F1 raw BEGIN repro above (low).
3. F5 detection by hostname substring: move to an explicit flag (e.g. BILLIE_DB_POOLED=1).
4. SidebarAppearance system flake (section 2).
5. Test-env parity: the test environment never sets prepared_statements=false, so the pooler configuration is not covered by the normal suite.
