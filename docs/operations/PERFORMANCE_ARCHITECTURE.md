# Performance architecture (December 2026 campaign)

This continues [PERFORMANCE_2026-12-06.md](PERFORMANCE_2026-12-06.md). That pass measured Production and found
that a warm finance page spends most of its time waiting for database round trips (~22 ms each, Cloud Run
us-east5 to Neon us-east-2). This campaign reduced the number of round trips and the work per round trip, and
added the tools that keep both from growing back. Nothing here changes infrastructure, schema or what a page shows.

Status: on `main`, tested locally. Not pushed, not deployed, not measured in Production.

## How to measure

| Tool | Purpose | Run |
| --- | --- | --- |
| `test/performance/query_budget_test.rb` | Ordinary suite, ~2 s. Fixed round-trip budgets per page, no growth with ledger size, page identical with and without batching | `bin/rails test test/performance/query_budget_test.rb` |
| `test/performance/page_benchmark.rb` | Heavy, on purpose only. 29 pages on a synthetic ledger; round trips, writes, database ms, wall P50/P95, allocations, bytes; writes `tmp/perf/<label>-<level>.json` | `PERF_LEVEL=L3 PERF_RUNS=7 PERF_LABEL=x bin/rails test test/performance/page_benchmark.rb` |
| `test/performance/support/synthetic_ledger.rb` | Deterministic ledgers, test environment only: L1 1k entries/10 accounts, L2 10k/30, L3 100k/100, L4 1M/300; imported and manual accounts, monthly statements, EUR and JPY accounts, monthly rate sheets | used by both |

`PERF_SHAPES=<page>` prints a page's statements grouped by shape (repeated shapes are N+1 candidates).
`est` columns are `wall + round trips x PERF_RTT_MS` (default 22): an estimate for a database one network hop
away, not a Production measurement. Run one benchmark at a time and give each its own database
(`TEST_ENV_NUMBER`); concurrent runs produced 10x outliers during this campaign.

## What changed

### 1. One pass over the ledger for account balances (`Finance::AccountFacts`)

The Accounts page asked per account for its movement, entry count, last entry, last adjustment, statement
comparison and currency lines: 49 statements at 10 accounts, 527 at 300. `AccountFacts` reads all of it in one
grouped statement (`FILTER` aggregates per account and currency, with each account's statement cutoffs joined
as a `VALUES` list). `OverviewData#balances`, `Fx::Portfolio`, `Amounts::NativeBalances`,
`BalanceSync.reconciliation_evidence`, `AccountTableData`, `NextStepFacts` and the account form share one
instance. Amount semantics are unchanged (`Amounts::Sql`); the previous per-account code is kept as the
reference in `test/services/finance/account_facts_test.rb`.

### 2. Sums in the database where no conversion happens (`Fx::LedgerValues#grouped`)

Categories, AI Insight, Tax, budgets, reports and the forecast loaded every entry and converted it in Ruby,
several times per page. Entries already in the reporting currency and exact at its minor unit need no
conversion and no rounding, so they are now summed in SQL; every other entry takes the old row-by-row path. The
two sets partition the scope. Scopes with their own `group/limit/offset/distinct/select/order/having` keep the
old path whole.

### 3. Several reads in one round trip (`BillieQueryPipeline`)

`BillieQueryPipeline.warm(relations...)` sends independent `SELECT`s in one libpq pipeline and stores each result
in Active Record's per-request query cache under the key Active Record itself computes. Readers are unchanged:
their query finds its result in the cache.

- `Finance::BaseController#warm_page_queries` (GET only) sends the shell reads (`#shell_queries`) with the
  page's own (`#page_queries`, defined by Accounts, Overview and Transactions).
- `AccountTableData#facts` sends the reads that need the account list as a second batch.
- `DeviceAccounts#entries` sends its two lookups together.

Rules that keep it safe:

- Reads only (`SELECT`/`WITH`, no locking, no eager-loading relation), never inside a transaction the caller
  opened, at most 40 statements.
- No new cache lifetime. The query cache is per request and Active Record clears it on every write, so a warmed
  result lives no longer than a result the page read itself at that moment. Nothing to invalidate from import,
  OCR or job code.
- A relation that no longer matches its reader costs one extra round trip and returns the right data;
  `query_budget_test.rb` fails. A warmed relation nobody reads costs database work only.
- Any error, or no answer within 15 s, falls back to ordinary queries (the connection is replaced after a
  timeout). Three failures in a row pause batching in that process for 10 minutes. `BILLIE_QUERY_PIPELINE=0`
  turns it off.
- It relies on Active Record internals (`to_sql_and_binds`, `type_casted_binds`, `cast_result`,
  `with_raw_connection`, the query cache store). `test/lib/billie_query_pipeline_test.rb` pins them: an
  upgrade that changes them fails those tests.

**Open verification:** Production reaches Neon through its pooler (PgBouncer, transaction mode). Pipelined
extended-protocol statements up to one `Sync` are a single implicit transaction, which transaction pooling
supports, but this has not been exercised against Neon. Verify on Development (Neon `development` branch) before
a Production release: load `/app/accounts`, expect `Pipeline` lines and no `[BillieQueryPipeline] skipped` in
the log. If the pooler refuses it, the breaker pauses batching and pages run as before.

Adding a page: define `page_queries` returning relations identical to the ones the action and its view run
(share a scope method where the relation is not trivial), add the path to `BUDGETS`, run the budget test.

### 4. Smaller fixes

| Where | Before | After |
| --- | --- | --- |
| `ReconciliationReport#balance_checks` | a pass over every day per statement pair | per-account prefix sums, two binary searches per pair |
| `ReconciliationReport#suspect_income_count`, `RecurringDetector` | instantiated every row with includes | pluck the columns read |
| `AccountTableData#recent` | `ROW_NUMBER()` over the whole ledger | one index probe per account (`LATERAL`, `index_finance_transactions_on_account_date_amount`) |
| `BalanceSync.ledger_balances` | every account over every account's days | each account over its own days |
| Statements page | a select of all accounts and a new-account form in every row (29.5 MB at 3000 statements x 100 accounts) | one template, filled on first open; `<noscript>` link for the server-rendered form |
| Data page statement list | a delete form per row | one form, per-button `formaction` |
| Page scripts and stylesheets | `/x.js` (edge Worker forces `no-store`) | `billie_public_asset_path` content-versioned URLs, cacheable for a year |
| `AccountsController#index` | computed balances, groups and net worth nobody read | removed |

## Results

Local machine, warm, same synthetic ledgers. `q` = database round trips; ms = wall P50; est = P95 estimate at 22 ms
per round trip. Baseline: commit `2ca0ff16` (harness only). After: `c669ab5d` for L1-L3; the L4 run used
`04663f49` (Accounts at 7 round trips, 5 since). L4 rows marked * were re-measured alone: the full L4 run
shared the machine with other test runs and those pages came out up to 10x slower in it (the L4 total below is
from that full run and includes the inflated values).

| Page | L2 q | L2 ms | L3 q | L3 ms | L3 est P95 | L4 q | L4 ms |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Accounts & Assets | 60 → 5 | 304 → 68 | 95 → 5 | 927 → 197 | 3216 → 373 | 527 → 7 | 6243 → 734 |
| Transactions | 21 → 10 | 72 → 41 | 20 → 9 | 103 → 121 | 578 → 378 | 20 → 9 | 293 → 286 * |
| Overview (page) | 13 → 4 | 43 → 10 | 13 → 4 | 10 → 10 | 297 → 101 | 13 → 4 | 17 → 14 |
| Overview position | 26 → 6 | 106 → 31 | 61 → 6 | 132 → 102 | 1476 → 255 | 161 → 6 | 534 → 494 |
| Categories | 27 → 26 | 383 → 204 | 27 → 26 | 3009 → 979 | 3687 → 1644 | 27 → 26 | 30132 → 7516 |
| AI Insight | 36 → 35 | 349 → 170 | 36 → 35 | 3618 → 1144 | 4897 → 1968 | 39 → 38 | 38010 → 7442 |
| Tax | 33 → 32 | 483 → 326 | 33 → 32 | 3309 → 1473 | 4310 → 2481 | 33 → 32 | 26532 → 8038 |
| Statements | 14 → 9 | 652 → 248 | 14 → 9 | 2952 → 822 | 3286 → 1057 | 15 → 9 | 15834 → 2784 |
| Reconciliation | 32 → 26 | 331 → 247 | 37 → 30 | 1542 → 794 | 2417 → 1476 | 49 → 42 | 5780 → 2956 |
| Recurring | 21 → 16 | 76 → 55 | 21 → 16 | 531 → 237 | 1094 → 596 | 21 → 16 | 6220 → 1370 |
| Reports | 54 → 30 | 146 → 128 | 89 → 30 | 388 → 245 | 2368 → 911 | 191 → 30 | 3248 → 1150 |
| Forecast | 58 → 34 | 944 → 812 | 93 → 34 | 2215 → 1366 | 4339 → 2139 | 196 → 34 | 14489 → 5902 |
| FX | 33 → 10 | 68 → 37 | 68 → 10 | 224 → 123 | 1834 → 381 | 169 → 10 | 856 → 560 |
| Next steps (JSON) | 63 → 41 | 985 → 824 | 98 → 41 | 2496 → 1609 | 4824 → 2679 | 203 → 41 | 15420 → 6039 |
| Account edit | 20 → 13 | 69 → 72 | 20 → 13 | 296 → 163 | 775 → 455 | 20 → 13 | 1171 → 684 * |
| All 29 pages | 709 → 436 | 5517 → 3725 | 922 → 438 | 22976 → 10565 | | 1880 → 454 | 168612 → 53619 |

Statements HTML: 5.7 MB → 1.8 MB (L2), 29.5 MB → 5.8 MB (L3), 183 MB → 17 MB (L4).

Against the campaign's targets (server P95, estimated for Production's round trip):

| Target | L2 | L3 | Verdict |
| --- | --- | --- | --- |
| Accounts & Assets ≤ 300 ms | 188 | 373 | met to about 30 accounts / 10k entries; above at 100 accounts / 100k entries, where the one ledger pass (~60 ms) and rendering 100 rows dominate |
| Transactions ≤ 400 ms | 270 | 378 | met |
| Financial Overview ≤ 500 ms | 98 (page), 170 (position) | 101, 255 | met |

These are estimates from local wall time plus 22 ms per round trip, not Production measurements.

## What is still slow, and why

- **Forecast and Next steps:** almost all of it is `Finance::ProphetProjector#predict` (~1.2 s per uncached fit
  at 100k entries). The test environment has no cache store; Production caches the fit. Owned by FIE V2.
- **Categories, AI Insight, Tax at 100k+ entries:** three to five whole-ledger aggregates per page plus the
  row-by-row conversion of foreign-currency entries. The next step is one aggregate per page shared by its
  readers, or the summary below.
- **Statements (paginated, owner decision 2026-12-08):** the list is server-side paged, 25 rows by default (`per_page` 25, 50 or 100; anything else is 25; `page` is clamped), newest import first with the id as tie-break. The count and the page are SQL (`COUNT`, `LIMIT/OFFSET`); the header count is the full total. The page has no search or filter (never had), so there is nothing to carry across pages besides `per_page` and `account_review`. Deep links: `?statement=<id>` (and the older no-JavaScript `?assign=<id>`) computes the page that holds that row with one scoped count, so `#statement-<id>` anchors still work; the Forecast links and the post-assign redirect use it. Another user's id finds nothing and falls back to `page`. `account_review=1` only switches the upload form into review mode, it is not a row filter, so it is kept on page links and the list is paged the same way. Round trips are constant (count, page, bank accounts of the page), tested in `test/integration/statements_pagination_test.rb`. The Settings > Your database list is separate and not paged.
- **Sign-in check:** two round trips per request (user, session) that cannot be batched without changing the
  authentication path.
- **Frontend:** `accounts-table.js` is 2.8 MB (461 KB gzip), `billie-command.js` 445 KB on every finance page,
  nine render-blocking stylesheets, full page loads (no Turbo Drive), `/app/next_steps` fetched on every page.

## Deferred: per-user summary invalidated by a data version

A persisted per-user summary (balances, category totals) would remove the whole-ledger pass from every page. It
needs a reliable "this user's ledger changed" signal. `updated_at` is not one: imports and maintenance use
`update_all`, `insert_all` and `update_columns`. The sound design is a `finance_data_versions` row per user,
bumped by statement-level triggers on the ledger tables, so no write path (Rails, OCR import, SQL maintenance)
can skip it. It was not built because `db/schema.rb` does not carry triggers, so the test database and any
environment loaded from the schema would silently lack them, and a missing trigger means stale money figures.
Building it needs: `structure.sql` or an idempotent trigger installer verified at boot, an additive migration,
and a fail-safe (no version row or trigger missing means compute live). This is an owner decision; see the
campaign report.

## Release status (2026-12-08, closure sessions `claude-2a86b28e` and `claude-1aaecdfc`)

| Gate | Status | Evidence |
| --- | --- | --- |
| Full regression, clean export | PASSED on `87400ceb` | `ops/release_regression.sh`: Rails 3805 tests 0 failures 0 errors; Identity 247; ops 199; Vitest 4347; tsc 0 errors; cargo 73 |
| Rails system tests, clean export | 64 tests, 0 failures, 1 error | `SidebarAppearanceTest` clicks "Hide" while `.bw-sidebar` is still animating its width (`transition: width`), so the 6 px resize handle intercepts the click. A test timing flake that passes alone. Not a Performance change; left to the sidebar owner |
| Small-ledger regressions (Reports 52->88, Reconciliation 93->153 ms) | NOT reproduced | docs/handoff/task-01/BASELINE-BENCHMARKS.md: L1 Reports 45->35 ms, Reconciliation 80->67 ms, paired and interleaved runs |
| Query pipeline through PgBouncer | local PgBouncer 1.26.1 in transaction mode: works, no fallback | docs/handoff/task-01/PERFORMANCE-CLOSURE.md section 5 |
| Query pipeline through **Neon's** pooler | **NOT VERIFIED** (no Neon credentials on the Mac mini) | Steps in PERFORMANCE-CLOSURE.md section 6 |
| Pooled-connection settings | `BILLIE_DB_POOLED` override added (`5311527a`); unset = previous `-pooler.` detection, rendered config byte-identical | `lib/billie_database_pooling.rb`, `test/lib/billie_database_pooling_test.rb` |
| GitHub | pushed `5e9f3e85..492d8bbc`, no force; local = remote | `git ls-remote origin refs/heads/main`; no Render deployment was created by the push |
| Development | hooks and launchd agent restored; update passes snapshot and validate, stops at migrate: "no .env.local" | `ops/dev-update.sh status` |
| Production | **NOT DEPLOYED, NOT MEASURED** | the Mac mini has no signed-in `gcloud`, `render` or `neonctl`; every release stage needs them |

Also fixed while closing:
- `87400ceb`: `ops/release_regression.sh` cargo suite returned its summary echo's exit code. A cargo build failure
  therefore passed the release gate. It now returns cargo's exit code and fails when there are no test results.
  The reused cargo target directory kept build-script paths of the previous deleted export, so every second run
  failed; the local crates are now cleaned first.
- `87400ceb`: `provider_registry_test` froze `Rails.env` for every later test (order-dependent failures).

When Production is released: if the Neon-pooler check has not passed by then, deploy with
`BILLIE_QUERY_PIPELINE=0`. Every other optimization works without the pipeline; only the round-trip batching is lost.

### Update, 2026-12-08 evening (after the owner signed in to gcloud, Neon and Render on the Mac mini)

| Item | Status | Evidence |
| --- | --- | --- |
| Neon pooler, pipeline | VERIFIED (Development) | Read-only script against the Neon `development` pooler (`-pooler.` host, `prepared_statements: false`): equivalence 30/30; 3 statements pipelined P50 30 ms vs sequential 80 ms; 4 threads x 15 rounds, 60 batches, 0 mismatches (more threads only hit the Rails pool size of 5); failing batch falls back, connection usable; timeout pauses; kill switch sends nothing. Pages on Development (synthetic demo user): `/app/accounts` 16 statements in one round trip (204 ms cold, 58 ms warm), others 3–9 statements in 31–39 ms; 0 `skipped`/`paused` lines |
| Development | VERIFIED | `ops/neon-dev-env.sh` written; tmux and Redis (brew service) were missing; identity did not start because of the blank `PWNED_CHECK=` in the copied `.env.example`, fixed in `f3031b84` (`env_ignore_empty`). `ops/dev-update.sh status`: deployed `84f296ba`, Web 200, identity 200, Dev.app embeds the commit |
| `retention.rb` advisory lock | FIXED, not yet deployed | Production `DATABASE_URL` (web and the `billie-prod-command-retention` job) is a pooler host, so the session lock was really unsafe. `f2199572`: `pg_try_advisory_xact_lock` in one transaction, per-user savepoints; `billie_command` tests 327 passed. Trade-off: a failure in the final global deletes rolls back that run's per-user deletions too (idempotent; the next run finishes) |
| Sidebar system-test flake | FIXED | `befbf08e`, test only: waits until `getAnimations()` is empty before each layout-dependent click; 10/10 runs |
| Release regression | PASSED on `f3031b84` | Rails 3805 tests 0 failures 0 errors; Identity 249; ops 199; Vitest 4347; tsc 0; cargo 73. The first run failed only on environment (Homebrew Node 26 hides jsdom's `localStorage`: 494 Vitest failures; no Redis: 2 Rails errors); `8733a12d` pins Node from `.nvmrc` and starts a disposable Redis |
| Push | `0989b3fb..f3031b84` | exactly the release candidate; later commits from other campaigns stay local at their request |
| Render sign-in | still needed | Only `preflight` uses it: it checks that the Render fallback (which has Production database access) is on main with Auto-Deploy off and not suspended (it is). Removing the check needs the owner to retire the fallback first |
| Production deploy | BLOCKED | (1) preflight fails at `ops/check_bundle_freshness.py`: the committed web bundles were last built at `03b9c7e7`; rebuilt from `f3031b84` each grows by ~335 KB (Overview 371 → 706 KB) because the NLP V2 lexicon is now in the `finance-core` import graph. Owned by the NLP/OCR campaign (told). (2) `backup` needs the owner's GPG backup key fingerprint in `~/.billieweather-backup/config`; this Mac has no key and no release audit history (earlier releases ran from the MacBook) |
| Production baseline | MEASURED (before) | Cloud Run request logs, revision `billie-prod-rails-00027-42l` (image `db73d001`), 2026-12-07 00:32 to 12-08 21:30, 0 5xx: first request per instance n=56 P50 20.7 s P95 45.4 s; `/app` n=14 P50 563 ms P95 2.0 s; `/app.json?section` n=76 P50 170 ms P95 699 ms; `/app/accounts` n=8 P50 1.3 s P95 2.6 s; `/app/transactions` n=6 P50 773 ms; `/app/categories` n=7 P50 858 ms P95 2.0 s. Small samples. No "after" measurement exists |

Cloud Run hardware and min/max instances were not changed (rails 4 CPU / 8 GiB, identity 2 CPU / 2 GiB, min 0).
Since the Neon pooler check passed, the release can keep the pipeline on; `BILLIE_QUERY_PIPELINE=0` stays the kill switch.
