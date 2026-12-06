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
