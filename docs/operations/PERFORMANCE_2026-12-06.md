# Authenticated performance pass, 2026-12-06 (claude-9b2bd195)

Scope: page transitions and data loading after sign-in on the website, Dev.app and Stable.app.
Cloud Run cold starts are measured separately below and are out of scope for the code changes.
Infrastructure is unchanged (Cloud Run Level 3, min 0 / max 3, current Neon); no paid service was added.

## 1. Evidence and verified root causes

Production (Cloud Run request logs and Rails "Completed" lines, 2026-12-01 21:33Z to 12-06 07:16Z, read-only):

| Path | n | P50 | P95 | Notes |
| --- | ---: | ---: | ---: | --- |
| `/app/insights/cards` (JSON) | 1161 | 466 ms | 747 ms | ~16 queries, nearly all ActiveRecord time |
| `/app.json?section=…` (Overview sections) | 589 | 322 ms | 989 ms | P99 5.1 s |
| `/app/next_steps` (async on every index page) | 248 | 1.0 s | 3.8 s | |
| `/app` | 94 | 457 ms | 1.0 s | |
| `/app/accounts` | 37 | 1.4 s | 3.9 s | 116 queries in one logged request |
| `/app/categories` | 27 | 1.4 s | 28.9 s | up to 1294 queries in one request |
| `POST /app/insights/cards/:id/events` | 1386 | 558 ms | | 57 % answered 429 (rate limit) |

Samples are small (private beta), mostly from the Level 2 configuration (Level 3 went live 12-06), and include
acceptance-harness traffic. First requests on a new instance: P50 239 ms, P95 41.7 s, max 50.2 s (n=24).

Root causes, in order of measured impact:

1. **Query count on a cross-network database.** Warm pages spend 80–95 % of their time in ActiveRecord, about
   28 ms per query on average (Cloud Run us-east5 → Neon us-east-2). Execution vs network time per query was NOT
   MEASURED (no database access was used). Every avoided query saves roughly that much.
2. **N+1 queries** that grow with the ledger:
   - `Fx::LedgerValues` loaded one FX rate sheet per distinct transaction date. This explains the 1294-query
     Categories request.
   - The reconciliation report ran one SUM per pair of adjacent statements.
   - The forecast ran one `find_by` per recurring rule and one `EXISTS` per candidate date.
   - `DatabaseOverview#storage_bytes` ran one query per table (58).
   - The insight-card sync ran one `EXISTS` per knowledge candidate on every card-list GET.
3. **Read-path locking and writes.** Every Finance page ran `BalanceSync.call`, which takes the User row lock
   (`SELECT … FOR UPDATE`), loads all statements, reloads the profile and DELETEs expired drafts.
   - Production logs show **no** lock timeouts, pool timeouts or `PG::` errors. The lock is therefore not the
     main cause of everyday latency.
   - It does serialize a person's pages behind any write that holds the lock (imports, statement edits).
     Measured: with the user row held for 2 s, base pages took 2063–2627 ms. With the change they take
     124–477 ms (§3).
4. **Static assets never cached.** The Worker forces `private, no-store` on everything except fingerprinted
   `/assets/*`. The layout loads ~12 hand-written `public/*.css|js` files by bare path, so each page view
   re-downloads them from Cloud Run: 549 `billie.css` requests for 99 `/app` views. Compression is already
   live (Cloudflare answers `content-encoding: br`), so no compression middleware was added.
5. **Client chatter.**
   - The Insights page posts one "displayed" event per card on every refresh, which caused the 429s.
   - Dev.app/Stable.app download `/categories` and every `/transactions` page twice per sync.
   - Every page that shows money re-downloads the FX archive.

## 2. Changes

Financial behaviour is unchanged. Every derived value is still computed from the same rows with the same rules.

| Change | Files |
| --- | --- |
| BalanceSync reads without a lock. It locks the user and recomputes under the lock only when the stored profile balance differs, then updates the caller's profile in place, so the extra `reload` is gone. Writers still serialize exactly as before. The profile currency is passed in, saving a query. | `app/services/finance/balance_sync.rb`, `app/controllers/finance/base_controller.rb` |
| Expired statement drafts are swept at most once per 10 minutes per person and Puma process, instead of a DELETE on every page. Expired drafts were already invisible (`StatementDraft.active`). The throttle is held in process memory: not in the session, because a read must never rewrite the cookie (`demo_studio_session_race_test`), and not in `Rails.cache`, which is Postgres in Production. | `base_controller.rb` |
| Statements index no longer syncs twice. The forecast passes its loaded profile to BalanceSync. | `statements_controller.rb`, `cash_flow_forecast.rb` |
| Locale candidates are evaluated lazily, so the team lookup only runs when no earlier choice applies. | `application_controller.rb` |
| `Fx::Store#latest_many` loads all needed rate sheets in one LATERAL query, with ordering identical to `latest`. `LedgerValues` prefetches them. | `fx/store.rb`, `fx/ledger_values.rb` |
| Statement continuity checks use one grouped SUM. | `reconciliation_report.rb` |
| The forecast loads accounts and posted recurring dates once per run. | `cash_flow_forecast.rb` |
| Storage size is one UNION ALL query. The ledger period is one MIN/MAX query. | `database_overview.rb` |
| The insight-card sync loads existing match keys once. | `categorization_insights.rb` |
| `finance_data_changed_at` is memoized per request. | `base_controller.rb` |
| Content-versioned public assets: `billie_public_asset_path("/billie.css")` returns `/billie.css?v=<16 hex SHA-256>`, recomputed when the file changes. A middleware answers `public, max-age=31536000, immutable` only when `v` is the digest of the file this process serves, and `no-store` otherwise. A rollout therefore never lets an old revision fill the cache under a new version. The Worker caches these URLs and follows the origin's Cache-Control. | `lib/billie_public_assets.rb`, `config/initializers/billie_public_assets.rb`, `app/views/layouts/billie.html.erb`, `app/views/shared/_ask_billie_widget.html.erb`, `ops/cloudflare/worker.mjs` |
| Web sync shares `/categories` and the `/transactions` pages between the three readers within one run, and starts the dimensions download alongside the data download. The order in which results are applied is unchanged. | `clients/universal/src/services/webSync.ts` |
| FX archive requests are shared across mounts for 60 s per token and archive version. An explicit refresh always asks the server. | `clients/universal/src/hooks/useFx.ts` |
| "displayed" insight events are recorded once per card per browser-tab session (sessionStorage, scoped by origin) on the website and in the apps. | `clients/universal/src/insights/displayedOnce.ts`, `web/insights.tsx`, `src/pages/Insights.tsx`, `public/insights.js` (rebuilt; the pre-change build reproduced the committed bundle byte for byte) |

## 3. Measurements (disposable PostgreSQL 18, Rails test environment)

Dataset: the Demo Studio personal seed (750 transactions, 10 accounts) plus 12 statements per account
(203 statements). Query counts are per request and exclude query-cache hits. The cache is cleared before
every request, as production does per request. Harness: a scratch integration test, not committed.

| Page | Queries before → after | Row locks | Writes |
| --- | --- | --- | --- |
| `/app/reports` | 100 → 42 | 1 → 0 | 1 → 0 |
| `/app/reconciliation` | 196 → 43 | 1 → 0 | 1 → 0 |
| `/app/categories` | 90 → 30 | 1 → 0 | 1 → 0 |
| `/app/insights` | 106 → 45 | 1 → 0 | 1 → 0 |
| `/app/tax` | 97 → 36 | 1 → 0 | 1 → 0 |
| `/app/data` | 93 → 29 | 1 → 0 | 1 → 0 |
| `/app/forecast` | 123 → 94 | 2 → 0 | 1 → 0 |
| `/app/next_steps` | 113 → 84 | 2 → 0 | 1 → 0 |
| `/app/accounts` | 59 → 50 | 1 → 0 | 1 → 0 |
| `/app/statements` | 30 → 15 | 2 → 0 | 1 → 0 |
| `/app/transactions` | 30 → 24 | 1 → 0 | 1 → 0 |
| Overview `forecast` section | 72 → 25 | 0 | 0 |
| All 29 measured pages and sections | **1490 → 841 (−44 %)** | every page 0 | every page 0 |

Every other Finance page saves the same 6–7 queries plus its lock and write. Overview sections other than
`forecast` were already lock-free and are unchanged (6–9 queries).

The FX N+1 scales with the number of distinct dates in other currencies. On this dataset Categories had 56 sheet
lookups. The production request with 1294 queries is consistent with a longer multi-currency history.

Lock contention, measured: another connection holds the user row for 2 s while a page is requested.

| Page | Before (HEAD f046b6eb) | After |
| --- | ---: | ---: |
| `/app/budgets` | 2063 ms | 124 ms |
| `/app/accounts` | 2627 ms | 477 ms |
| `/app/transactions` | 2157 ms | 143 ms |

Local wall time: `git archive` export of HEAD versus the same export plus these changes. Each ran twice,
alternating, with 9 iterations per page; the table shows the better run's P50. The local database answers in
well under a millisecond, so this mostly shows CPU and query overhead, not network round trips. The machine
was shared (load average ~6).

| Page | P50 before | P50 after |
| --- | ---: | ---: |
| `/app/reconciliation` | 371 ms | 177 ms |
| `/app/receivables` | 225 ms | 154 ms |
| `/app/categories` | 210 ms | 159 ms |
| `/app/tax` | 298 ms | 227 ms |
| `/app/accounts` | 173 ms | 137 ms |
| `/app/data` | 133 ms | 102 ms |
| Overview `forecast` section | 72 ms | 49 ms |
| Sum over the 29 pages and sections | 6428 ms | 5612 ms (−13 %) |

Production latency after the change: NOT MEASURED. Nothing is deployed to Production. The estimate at
~28 ms per query is roughly 170 ms saved on every Finance page and 1–2 s on Reports, Reconciliation,
Categories, Tax and Data. It must be confirmed with the same log query after a release.

## 4. Remaining bottlenecks (measured, not changed)

- The forecast CPU path (Prophet fit) costs ~1 s per uncached fit. Production caches it in Postgres
  (`BilliePostgresCacheStore`) under a key that includes `MAX(updated_at)`, so any ledger edit refits.
- `/app/forecast` GET writes forecast assumption rows (`ForecastAssumptionBuilder`, 13 `find_or_create_by!` here)
  by design (Data Loop B). Receivables customer profiles load per customer (4–5 queries each).
- The Overview fires 8 section requests. Each pays authentication, the sidebar and the profile (~6 queries)
  again. A combined `section=all` response would remove that.
- Per-page shell: the session user plus the `UserSession` lookup, `DeviceAccounts` (2 queries,
  multi-account), `SidebarOrder` and `ModulePreference`.
- The web layout is a full page load on every navigation (no Turbo Drive), with ~880 KB of JS on the
  Overview and a 445 KB command-bar bundle parsed on every Finance page.
- Cold start: 25–50 s first-request stalls with min-instances 0. CLOUD_RUN_LEVEL3.md measured ~35 s for Rails.

## 5. Infrastructure observations (no change made)

- Connections: 4 Puma workers × 5 threads = 20 per instance (pool 5 per process), matching concurrency 20.
  At max 3 instances that is 60, plus up to 12 LISTEN sessions. That is within ~112 for a 0.25 CU Neon compute.
  Production `BILLIE_DB_HOST` is the direct (non-pooler) host. The live Neon compute size and connection count
  were NOT MEASURED.
- No pool waits or lock timeouts were found in 30,000 log lines, so a pool or worker change is not supported by
  evidence.
- Co-locating Rails and Neon, or measuring per-query network time, is the next infrastructure question. It needs
  owner approval and is not part of this change.

## 6. Owner decisions

1. Deploy the Worker change (`ops/cloudflare/worker.mjs`, `billie-prod-edge`). This is a Production edge
   change. Until then, versioned URLs behave exactly like today: still `no-store` at the edge.
2. Production release of these commits through `ops/release.sh`.
3. Whether to keep min-instances 0, given the cold-start numbers above. The configuration was left unchanged as
   instructed.

## 7. Verification

- Full non-system Rails suite on a `git archive` export of HEAD (3589 tests) and the same export plus these
  changes (3602 tests). Both have the same 14 failures and errors, all specific to the export (missing built
  `application.js`, font-blob history checks). There are no new failures.
- Universal client: `tsc --noEmit` is clean. Vitest: 3580 passed, with 3 failures under full-suite load. Of those,
  `privacy.test.ts` was a real catch (a forbidden `body:` token in webSync.ts, fixed). The other two pass in
  isolation.
- Cloudflare Worker: `node --test ops/cloudflare/worker.test.mjs` 10/10.

## 8. Phase II (owner-approved 2026-12-06)

### 8.1 Region co-location: measured, no move recommended

Per-query cost in Production is the network round trip, not query execution. TCP connect time to the
Production Neon endpoint (pooler and direct, AWS us-east-2), 25 samples per run, two runs per region,
from temporary Cloud Run jobs (python:3.12-slim, no credentials, deleted afterwards):

| From (GCP)   | p50 ms      | min ms      | p95 ms      |
|--------------|-------------|-------------|-------------|
| us-east5 (current) | 22.2 / 23.2 | 20.1 / 21.2 | 23.9 / 24.8 |
| us-east4     | 20.5 / 21.1 | 18.4 / 18.5 | 21.9 / 22.8 |
| us-central1  | 22.7 / 22.9 | 21.1 / 21.5 | 24.7 / 25.6 |
| us-east1     | not measured (project region quota) | | |

AWS us-east-2 and GCP us-east5 are both in Ohio, but the inter-cloud path costs ~22 ms per round trip,
and no GCP region gets meaningfully closer (best: us-east4, ~2 ms less, ~8 %). Moving Cloud Run,
Identity, the scheduled jobs, secrets and the Worker origins to another GCP region would therefore buy
at most ~2 ms per query, for a full migration's risk. **Decision (engineering): do not move the app.**
The large win is co-locating the database with the app: a database inside GCP us-east5 (or the app
inside AWS us-east-2) turns ~22 ms per query into ~1 ms. The owner already plans to replace the
database; placing the replacement in **GCP us-east5** is the single most effective latency decision
available (roughly 20x less per-query latency; pages here run 10-66 queries). Until then the lever is
fewer round trips per page (8.2).

### 8.2 Query consolidation (committed 4f5f8cc4 and the follow-up)

- Receivables: one Analysis per forecast page (was two); invoices and promise events read once per
  Analysis and shared with LearnedAdjustments, Features and CustomerProfile; today's prediction
  snapshots in one query. Output byte-identical to the previous code on the seeded Demo Studio
  dataset at three dates. Query count no longer grows with the number of customers.
- Forecast snapshot assumptions: existing rows read once per view (13 SELECTs -> 1).
- Every finance page: BalanceSync reuses the page's bank accounts (-1 query per page).
- Overview balances of snapshot accounts, and BalanceSync.reconciliation_evidence / the accounts
  table's statement check: one grouped query instead of one SUM per account (equivalence tests
  against BankAccount#balance).
- Overview web client: the forecast section no longer waits for the position request (d53f6912).

Local harness, 29 pages and Overview sections, same seeded dataset: **841 -> 761 queries** after
Phase I's 1490 -> 841. Largest: /app/forecast 94 -> 66, /app/next_steps 84 -> 65,
/app/receivables 48 -> 32, /app/accounts 50 -> 48; every other finance HTML page -1.
At ~23 ms per query that is roughly 0.6 s less on /app/forecast and 0.4 s on /app/next_steps in
Production (estimate from the measured RTT, to be confirmed by Production measurement after release).

### 8.3 Per-user financial summary cache: designed, deliberately not implemented on the current schema

Invalidation has to cover every writer. The finance code has 136 bulk or raw write sites
(`update_all`, `delete_all`, `insert_all`, `update_columns`, `exec_*`) that bypass model callbacks and
often `updated_at`, so neither callbacks nor `updated_at` fingerprints can make a cached balance
provably current; a stale balance is a financial-correctness failure, not a performance trade-off.

The design that is safe:

1. `finance_data_versions(user_id PK, version bigint)` bumped by statement-level `AFTER INSERT/UPDATE/
   DELETE` triggers (transition tables, one upsert per statement for the distinct `user_id`s, old and
   new) on all 84 per-user finance tables, plus parent-resolving triggers for the 9 child tables
   without `user_id` (budget allocations/goals/revisions, currency balances, loan rate periods, pending
   accounting posts, learning tables). Global inputs (FX sheets, market prices) enter the cache key
   by their latest id instead.
2. Cache key `[user_id, version, latest FX sheet id, finance_today, locale, section, scope params]`;
   the version is read before the data, so an entry can only be newer than its key, never older.
3. Use only where one cache read (one query, `BilliePostgresCacheStore`) replaces several: Overview
   sections and the forecast projection.

Blocker: the repository uses `db/schema.rb`, which cannot represent triggers or functions, so test and
CI databases (loaded from `schema.rb`) would silently run without invalidation. That needs either a
switch to `structure.sql` (affects every session's migration workflow) or a trigger-install hook on
schema load. Both belong with the owner's planned database replacement: build the version table and
triggers into the new database's schema from the start.

### 8.4 Navigation and assets

- Pages are full page loads (no Turbo Drive). The cost of each navigation besides the HTML is the
  re-download of 11 stylesheets and 5 scripts, which the Worker currently forces to `private,
  no-store`; the asset-cache rule (owner item B) makes them immutable in the browser and at the edge,
  so later navigations fetch only the HTML. Turbo Drive was not added: every page mounts React islands
  on load, and changing that model is a cross-page behaviour change for little gain once assets cache.
- Compression: Cloudflare already serves Brotli (`content-encoding: br`, verified on billie.css and
  billie-command.js); no Rails compression middleware added.
- `billie-command.js` (445 KB, 142 KB gzip) loads with `defer` on finance pages; once immutable it costs
  one download per release, so lazy loading was not worth delaying the command bar's first keystroke.

### 8.5 Follow-up consolidation (c2b8851e, db73d001)

- Cash-flow forecast: the four history dates (baseline and overall, first and last) in one conditional
  MIN/MAX aggregate; the averaging window reuses the baseline's first date when history is current.
- Loan repayment exclusions: loan accounts of all active transfer rules in one query.
- One forecast run reads the user's bank accounts once (balance summary, currency check, recurring overlay).
- Receivables evaluation: counts in one query, mature snapshots loaded once for all horizons and the
  payment-date error; expected collections: one DISTINCT ON query for every customer's recurring match.
- Equivalence tests compare each against the queries it replaces.

Local harness: **761 -> 729 queries** (Phase I+II: 1490 -> 729). /app/forecast 66 -> 54,
/app/next_steps 65 -> 54, /app/receivables 32 -> 28, forecast section 25 -> 20.

Also shipped: `BilliePublicAssets::Middleware` reads the path and version before the app runs (36397e70).
Warden's 401 rewrites `PATH_INFO`, so an anonymous `/app.js?v=<hex>` kept Devise's `no-cache` and
Cloudflare held it (EXPIRED, revalidated each time). No private response was exposed: the Worker strips
Cookie and Authorization from cacheable requests.

## 9. Production results

### 9.1 Release 03b9c7e7 (rails billie-prod-rails-00026-s9q, 2026-12-06 23:14Z)

Probe: `POST /demo` guest session, 5 requests per page, median; before on 00025-tlg (22:00Z), after on
00026-s9q (23:24Z). Same synthetic demo dataset both times.

| Page | Before ms | After ms | Change |
|---|---|---|---|
| /app | 604 | 524 | -13 % |
| /app/transactions | 1188 | 916 | -23 % |
| /app/accounts | 1573 | 1374 | -13 % |
| /app/reports | 1185 | 796 | -33 % |
| /app/forecast | 1736 | 1464 | -16 % |
| /app/next_steps | 853 | 632 | -26 % |
| /app/receivables | 834 | 607 | -27 % |
| Overview forecast section | 1048 | 1047 | 0 % |
| Sum of all 22 probed pages and sections | 19228 | 15993 | -17 % |

Cloud Run request logs, successful `/app*` requests (small samples, include probe and acceptance
traffic, cold starts not separated):

| Revision | n | P50 ms | P95 ms | P99 ms |
|---|---|---|---|---|
| 00025-tlg (4 days before) | 193 | 747 | 3919 | 7794 |
| 00026-s9q (first 2 hours) | 134 | 529 | 1216 | 2125 |

HTML pages alone: P50 922 -> 683, P95 4097 -> 1265. `/app.json` sections: P50 202 -> 166, P95 1342 -> 817.
Re-measure once real traffic has accumulated; these are early numbers.

### 9.2 Release db73d001 (rails billie-prod-rails-00027-42l, 2026-12-07 00:33Z)

Application release: no migrations, Identity image reused (00017-b4t), the same Cloud Run settings as
03b9c7e7 (Level 3, min 0, max 3, concurrency 20; registration closed, mail suspended). Every gate
passed, including the full regression on a clean export (Rails 3701 tests, 0 failures). Rollback: rails
00026-s9q. Jobs fx and privacy-retention re-pointed to the new digest; fx ran once and succeeded.

Same probe, immediately before (00026-s9q, 00:20Z) and after (00027-42l, 00:40Z):

| Page | Before ms | After ms | Change |
|---|---|---|---|
| /app/forecast | 1121 | 987 | -12 % |
| Overview forecast section | 999 | 813 | -19 % |
| /app/reports | 844 | 660 | -22 % |
| /app/categories | 1164 | 999 | -14 % |
| /app/next_steps | 706 | 658 | -7 % |
| /app/receivables | 691 | 652 | -6 % |
| Sum of all 22 probed pages and sections | 16454 | 15598 | -5 % |

With 5 requests per page, pages under ~700 ms vary by up to ~±20 % between runs (several untouched
pages moved by that much in both directions). Only the forecast pages' change is larger than that noise
and matches the change made.

Edge after this release: anonymous `/app.js?v=<hex>` returns 401 `no-store` (BYPASS; it was cached as
EXPIRED). The current `billie.css?v=` returns HIT with `immutable`, a wrong version returns `no-store`,
and `/app` returns `private, no-store`.

### 9.3 What is left, in order of effect

1. Database co-location (8.1): the replacement database in GCP us-east5. About 20 ms less per query, on
   pages that still run 20-60 queries. This is larger than everything else on this list combined.
2. Per-user summary cache (8.3), built into the replacement database's schema with the version triggers.
3. Remaining per-page duplicates: `Fx::Portfolio#value` runs one balance SUM per currency group, and
   the account menu re-reads the user and session rows (Multi-Account, `DeviceAccounts#entries`). Each
   costs one or two queries per page.
