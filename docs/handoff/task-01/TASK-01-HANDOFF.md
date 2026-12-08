# Task 01 handoff: Financial Data Consistency & Materialization Engine

Prepared 2026-12-08 by session `claude-1aaecdfc`. An Opus orchestrator coordinated Sonnet and Haiku agents. The
campaign took no architectural decisions: everything below is either evidence or an open choice.

## 1. Reading order (about 2 hours)

1. This file.
2. FABLE-ESCALATION-QUEUE.md: the ten open problems, Q1-Q10, with their evidence.
3. FINANCIAL-MUTATION-INVENTORY.md §1-§2: the bypass table and the change signals that exist today.
4. FINANCIAL-CALCULATION-INVENTORY.md §0, §13, §14, §18, §19.
5. DATABASE-ARCHITECTURE-INVENTORY.md §0, §6, §7, §9, §10.
6. STATEMENT-DATA-INVENTORY.md §0, §10 (needed for the canonical statement format).
7. TEST-INFRASTRUCTURE.md and BASELINE-BENCHMARKS.md, before writing code.
8. CROSS-CAMPAIGN-DEPENDENCIES.md, before touching a shared interface.

REPOSITORY-AUDIT.md maps all of these. PERFORMANCE-CLOSURE.md covers the test environment and the query pipeline.

## 2. Verified facts that shape the design

| # | Fact | Evidence |
| --- | --- | --- |
| 1 | Nothing financial is materialized for reads: balances, totals, net worth and forecasts are recomputed from `finance_transactions` per request. The only cache is the Prophet fit | calculation §0, §12 |
| 2 | "Live" = `deleted_at IS NULL AND superseded_by_id IS NULL AND settled_into_id IS NULL`; "included" adds exclusion, kind and posting filters. Amount rules exist in SQL, Ruby, TypeScript and the Tauri client | `transaction.rb:54-56`, `amounts/sql.rb`, calculation §0 |
| 3 | No data-version signal exists. 29 write paths bypass callbacks and/or `updated_at`; purge is a hard delete with no touch | mutation §1-§2, DB §9 |
| 4 | Writers serialize on `User#with_lock`; isolation is READ COMMITTED; there is no optimistic locking on money rows | `ledger.rb:341`, DB §6, R3 |
| 5 | PostgreSQL has zero triggers, and `db/schema.rb` cannot carry them; `ops/migration_safety.rb` stops Development updates for them | DB §3, PERFORMANCE_ARCHITECTURE.md "Deferred" |
| 6 | Balance (7 readers), cash balance (5) and net worth (8) are computed by different paths with known differences and few agreement tests | calculation §14 D1-D3 |
| 7 | Stored derived data: `finance_profiles.current_balance` (written on page views), forecast and receivable snapshots (once per day), client-computed report snapshots, and an async journal for business books only | calculation §13 |
| 8 | Money is `numeric(15,2)`; 3-decimal currencies are not representable | DB §1.1, test-infra §5.4 |
| 9 | Client sync is download-only, has no cursor or tombstones, and the device keeps provenance the server drops | DB §5.3, statement §0 |
| 10 | Other campaigns (FIE V2 branches, OCR H2) add no migration and write no finance rows. FIE's forecast extractor depends on the signatures and default results of `BalanceSync.summary`, `Fx::LedgerValues#grouped` and `Fx::Portfolio#value` | cross-campaign §2-§4 |
| 11 | NLP V2 landed on `main` after the inventories were written (0118e215, 1981873f). It changes how `Finance::Categorizer` and finance-core assign categories to new rows, adds `app/services/finance/nlp` and `rake finance:nlp:preview`; no migration. Categorization drives `kind` through `sync_kinds_for_category!` (mutation §1 row 6), so it is a write path into totals | `git show 0118e215 --stat`, docs/progress/NLP_V2_CAMPAIGN.md |

## 3. Tools ready to use

- `test/consistency/` (commit 8430f29a) contains:
  - eight deterministic scenarios: baseline, multi-currency (JPY/KWD/BHD), historical corrections, bulk import,
    deletion, duplicates, interrupted jobs, concurrent mutations;
  - a plain-SQL `Oracle`;
  - a smoke test comparing them with the current calculators.
  
  Sizes L1-L4 come from `BilliePerf::SyntheticLedger`, and `CONSISTENCY_LEVEL` selects the size. See
  TEST-INFRASTRUCTURE.md.
- `test/performance/`: query budgets (ordinary suite), the page benchmark, and the synthetic ledger L1 (1k) to L4 (1M).
- Equivalence-test pattern with the previous implementation kept as a reference, for example
  `test/services/finance/account_facts_test.rb`.
- Environment commands: PERFORMANCE-CLOSURE.md §1. Rails needs `eval "$(mise env -s bash)"`, Node needs
  `mise exec node@24.15.0`, and Redis and PostgreSQL run as scratch instances on free ports.

### Baseline headlines (BASELINE-BENCHMARKS.md, 7f374566; local machine shared with other sessions, so a single number is noise to about 15%)

- No small-ledger regression after the Performance campaign. Paired runs on `main` and `2ca0ff16`:
  - round trips fell for Transactions (21 to 10), Account edit (20 to 13) and Overview (13 to 4), with wall time at
    parity;
  - Reports and Reconciliation are faster on `main`.
- L4 (1M entries):
  - Categories, AI Insight and Tax take about 9 to 10 s per page, and the cost is in Ruby (30 to 45 M allocations),
    not the database. These are the clearest targets for materialization.
  - Statements, now paginated, takes 8 round trips, 211 ms and 110 KB of HTML (17 MB before).
- Calculators at L3 (100k entries) take 3 to 5 statements each, 22 for the whole overview. `AccountFacts` takes
  175 ms and `Fx::LedgerValues#grouped` 362 ms.
- Writes:
  - Importing 1,000 CSV rows takes 69 to 103 statements.
  - Deleting an entry costs 11 statements, and purging it 19, per entry; neither has a bulk mode.

## 4. Rules that constrain implementation

- AGENTS.md: work on `main` only, claim before editing (`ops/main-commit.sh`), and claim `db/schema.rb` before a Rails
  migration and `clients/universal/src-tauri/migrations` before a SQLite migration. Never edit a migration already on
  `main`.
- Additive migrations reach Development automatically once the hooks are enabled. Triggers, functions, backfills and
  constraint rewrites stop the update for review.
- Keep the signatures and default results of `BalanceSync.summary`, `reconciliation_evidence`, `Fx::LedgerValues`,
  `Fx::Portfolio#value` and `Amounts::NativeBalances`. The FIE V2 branches depend on them.
- Announce migrations and interface changes in `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md` before writing them.
- `query_budget_test.rb` fixes the round trips per page. A `page_queries` relation must stay textually identical to
  what its reader runs.

## 5. Pending decision ledger

| # | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| D1 | Enable Development on this Mac: run `git config core.hooksPath .githooks`, `ops/dev-update.sh install-agent`, and possibly `ops/bootstrap-mac-mini.sh` | owner | automatic Development updates; main-only hook enforcement |
| D2 | Provide Neon `development` credentials (`.env.local`) on this Mac | owner | Neon pooler verification of `BillieQueryPipeline` (gate before a Production release of the Performance work) |
| D3 | gcloud authentication for the Production deploy | owner (via session billieweather-f9) | Production release |
| D4 | `structure.sql` or a verified trigger installer, i.e. how non-schema.rb database objects are kept | Task 01 design, then owner | Q1, Q4 |
| D5 | Support for 3-decimal currencies (OCR OD-1) | owner | Q5 |
| D6 | Statement or ledger wins after a back-dated correction | owner (product) | Q3 |
| D7 | Authorization to start Fable on Task 01 (current policy: Fable only when the user explicitly authorizes it) | owner | Task 01 start |

## 6. Readiness

Ready to start design. Q1 (data-version signal), Q2 (canonical figures) and Q4 (representation of database objects)
can begin immediately from the evidence here. Q3 and Q5 need owner input on product rules but don't block the core
design. No preparation item is outstanding apart from the owner actions D1-D3, which affect environments, not the
design.
