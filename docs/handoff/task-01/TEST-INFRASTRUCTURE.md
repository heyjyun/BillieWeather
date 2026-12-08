# Task 01 test infrastructure: synthetic consistency scenarios

Reusable, deterministic test infrastructure for "Financial Data Consistency & Materialization Engine". It contains
**no** engine, versioning, caching or invariant system: only datasets, an independent reference oracle, and a smoke
test proving both work against the current code. Labels: **VERIFIED** = observed in a run for this document;
**ASSUMPTION** = inferred from reading code, not run.

## 1. What already existed (reused by composition, not edited)

| Piece | Where | Use |
| --- | --- | --- |
| `BilliePerf::SyntheticLedger` | `test/performance/support/synthetic_ledger.rb` | Raw-INSERT ledgers: L1 1k/10 accounts, L2 10k/30, L3 100k/100, L4 1M/300; 5 years; ~1 % trashed, a few pending, imported accounts (monthly statements whose closing balance equals the ledger) and manual snapshot accounts, EUR (1 in 10) and JPY (1 in 10), 2 % foreign original amounts, monthly FX sheets. Also accepts any `transactions:/accounts:` pair. |
| `BilliePerf::Probe` | `test/performance/support/probe.rb` | Counts round trips, writes, locks per request. |
| Page benchmark | `test/performance/page_benchmark.rb` | Not in the suite; `PERF_LEVEL=L2 bin/rails test test/performance/page_benchmark.rb`. |
| Query budgets | `test/performance/query_budget_test.rb` | In the suite; round trips per page must not grow with accounts/entries. |
| Equivalence pattern | `test/services/finance/account_facts_test.rb` | A **reference implementation** (`ReferenceBalances`, the pre-AccountFacts queries) is kept inside the test and the new reader must return the same figures over a seeded ledger covering every account shape. Copy this pattern for any materialized figure: keep the old query as the oracle, assert equality, vary the seed. |
| Other pattern tests | `test/services/finance/duplicate_import_test.rb`, `data_deletion_test.rb`, `multi_currency/automatic_posting_test.rb` | Examples of driving the real write paths. |

## 2. What was added (`test/consistency/`)

| File | Content |
| --- | --- |
| `support/scenarios.rb` | `BillieConsistency::Scenarios`: eight scenarios (below), `FlakyPoster` fault injector, `cleanup`. |
| `support/oracle.rb` | `BillieConsistency::Oracle`: plain-SQL reference figures. **A reference, not an architecture.** |
| `scenarios_smoke_test.rb` | Runs every scenario at `:small`, checks manifests, compares the Oracle with `BankAccount.balances_for`, `BankAccount#balance` and `OverviewData#balances`. |

Design: each scenario builds a **bed** with `SyntheticLedger` (so every scenario exists at every size and has the
imported/manual/EUR/JPY mix), then performs its own operations through the **real write paths**, and returns
`Result(user:, manifest:)`. `manifest[:expected][:balances]` is a plain-Ruby **shadow** ({account_id => BigDecimal}) kept
alongside the operations, so there are three independent opinions on a balance: shadow, Oracle, app calculators.
Where a shadow cannot exist (the raw bed, concurrency) the manifest says so.

### Scenarios

| Scenario | Real paths used | Manifest highlights |
| --- | --- | --- |
| `baseline` | SyntheticLedger only | counts, currencies, Oracle balances, generation seconds |
| `multi_currency` | `Ledger#create` (bulk), `BankAccount.create!` | USD/EUR/JPY(0 dp)/KWD, BHD(3 dp)/GBP accounts; `precision_probe` of what is accepted |
| `historical_corrections` | `Ledger#update` (amount, date moved before the opening date, account), `Ledger#create` back-dated before a statement cutoff, `StatementImporter` with a closing balance, `BankAccount#update!(opening_balance:)` | `trace`: shadow balances after each of 6 steps; ids of edited entries |
| `bulk_import` | `StatementImporter` x3 (generated CSV, 120 rows), `BatchStatementImport` | statement ids, rows imported, batch results |
| `deletion` | `Ledger#delete`, `#restore`, `#purge`, `#batch(delete)`, `DataDeletion` on a second user | ids per state; the other user's counts before/after |
| `duplicate_events` | importer (duplicate rows in a file, same file twice, overlapping file), `ReceiptIngestion` twice, `RecurringPoster` twice | per-event outcome |
| `interrupted_jobs` | `StatementPostJob` with `AutomaticPosting.new` stubbed to raise on call 4; importer with `ImportPlan#insert!` raising after the rows were written; `BatchStatementImport` with an invalid middle file | state left after each failure |
| `concurrent_mutations` | 4 threads x 8 rounds of `Ledger#create/update/adjust_balance` on one account and one shared entry, each thread on its own connection | operations log, errors, elapsed |

Not covered (**gaps**): receipt-to-entry conversion (`ReceiptReconciler#record!`) and receipt matching/supersession,
`Settlements::Recorder` (pending to posted, settled amounts), transfers and loan payments, `Ledger#undo_batch`,
statement deletion, PDF/OCR drafts, `AccountingPostJob`, SQLite/Tauri client. The bed contains pending rows and foreign
original amounts, but no settled or superseded rows, so the `settled_*`/`superseded_by_id` branches of the Oracle are
**ASSUMPTION** only (they restate `Amounts::Sql`/`Transaction.live`, unexercised here).

### Oracle (`Oracle.new(user)`)

`account_balances(as_of:)`, `currency_totals`, `net_worth_inputs` (assets/liabilities per currency, **before FX**),
`flows(from:, to:)` (income/expense per currency), `counts`, `statement_drift` (statements whose closing balance differs
from the ledger on their closing date), `figures` (balances + totals + inputs + counts). It restates the rules
independently of `Amounts::Sql`, `AccountFacts`, `BalanceSync`, `OverviewData` (rules in the class comment). Net worth in
the base currency (FX through `Fx::Portfolio`) is deliberately not reimplemented.

## 3. How to run

```
# once: your own database (database.yml appends TEST_ENV_NUMBER; the repo directory name is also part of the name)
eval "$(mise env -s bash)" && RAILS_ENV=test TEST_ENV_NUMBER=5 bin/rails db:create db:schema:load

# smoke test, small size, all scenarios (about 10 s)
TEST_ENV_NUMBER=5 bin/rails test test/consistency/scenarios_smoke_test.rb

# larger sizes (same assertions; the bed is bigger)
CONSISTENCY_LEVEL=L1 TEST_ENV_NUMBER=5 bin/rails test test/consistency/scenarios_smoke_test.rb   # 1k
CONSISTENCY_LEVEL=L2 ...   # 10k      CONSISTENCY_LEVEL=L3 ...   # 100k      CONSISTENCY_LEVEL=L4 ...   # 1M

# from a console / runner (committed rows: remove them with Scenarios.cleanup)
RAILS_ENV=test TEST_ENV_NUMBER=5 bin/rails runner 'require "./test/consistency/support/scenarios"
  r = BillieConsistency::Scenarios.historical_corrections(size: "L1"); pp r.manifest; pp BillieConsistency::Oracle.new(r.user).figures
  BillieConsistency::Scenarios.cleanup(r.user)'
```

`BillieConsistency::Scenarios.run(:name, size: "L2", seed: 1, today: Date.new(2026, 6, 1))`. Options per scenario are
keyword arguments (`threads:`, `rounds:`, `fail_after:`, `files:`, `rows_per_file:`). Sizes: `:small` (240 entries,
10 accounts), `"L1"`..`"L4"`. `today:` pins every date (default `user.finance_today`); same seed + same `today` gives the
same data. Ordinary scenarios run inside the test transaction and roll back. `concurrent_mutations` needs real parallel
connections and so **commits**: its test class sets `self.use_transactional_tests = false` and calls
`Scenarios.cleanup(user)` in `ensure` (`DataDeletion` then `user.destroy!`). Other agents' DBs are separate when
`TEST_ENV_NUMBER` differs; the scenarios never touch Neon, Production, :3000 or :8100.

## 4. Measured generation times

Local PostgreSQL, test DB `..._test_BillieWeather5`, one process, other agents running (noisy).

| Size | Result | Status |
| --- | --- | --- |
| `:small` 240 / 10 | whole smoke test (8 scenarios, 236 assertions): about 9-10 s; interrupted_jobs is the slowest (3.6 s, business-book posting) | VERIFIED |
| L1 1k / 10 | bed 0.4 s; Oracle `figures` under 0.05 s | VERIFIED |
| L2 10k / 30 | bed 0.9 s; Oracle `figures` under 0.05 s | VERIFIED |
| L3 100k / 100 | bed 4.4 s (one scenario, `baseline`); Oracle `figures` 0.02 s; `BankAccount.balances_for` 0.06 s and equal to the Oracle; cleanup (`DataDeletion` + user destroy) 5.9 s. Smoke test at L3 not run | VERIFIED (baseline only) |
| L4 1M / 300 | not run (the synthetic ledger's own note: it needs minutes and many GB of WAL) | ASSUMPTION |

Full smoke test with `CONSISTENCY_LEVEL=L2`: 8 tests, 411 assertions, 16 s (VERIFIED). `interrupted_jobs` always uses the small bed (making a book a business book posts the whole ledger at about 30 entries/s; at 10k entries it ran for minutes), so its time does not grow with the level.

Time goes to the scenario's own operations, not the bed: `Ledger` writes are one transaction plus audit row each;
`ledger.bulk` is used where a scenario creates many entries.

## 5. Findings and legitimate differences (VERIFIED unless marked)

1. **Oracle == `BankAccount.balances_for` == `BankAccount#balance`** for every account, with and without `as_of`, in
   every scenario (small size). No inconsistency found there.
2. **`OverviewData#balances` differs from the Oracle on statement-backed credit/loan accounts of the synthetic bed, by
   sign convention.** The bed writes statement closing balances as the signed ledger sum (negative = owed). The app
   reads a liability statement's printed closing balance as the amount owed (positive) and negates it
   (`OverviewData#statement_balance`), so the overview shows `+926.04` where the ledger says `-926.04`; with rows after
   the statement the gap is exactly 2 x the closing balance. This is a bed convention (a real bank prints a positive
   amount owed), not an app defect; the smoke test asserts that this is the only difference
   (`assert_only_liability_sign_differences`, exact at small and L2). If an engine reuses the bed it must follow the same
   convention or the bed should be corrected in `test/performance` by its owner.
3. **A back-dated entry before a statement cutoff makes ledger and statement disagree** (`historical_corrections`):
   the statement keeps the bank's closing figure, the ledger moves by the entry. `OverviewData` for a manual account
   follows the ledger, for a statement-backed account the statement plus later rows. Which one is right is a product
   decision; `Oracle#statement_drift` lists such statements.
4. **Three-decimal currencies are not representable.** `Fx::Registry::UNITS` lists KWD/BHD with 3 decimals and
   `BankAccount.create!` accepts KWD, but the ledger refuses `1.234` KWD (`amount_precision`: `Ledger#money!` rounds
   to 2 places; the column is `numeric(15,2)`), and a BHD opening balance of `0.125` is refused while KWD `1.250`
   is accepted (the validator uses `min(2, places)`). Statements cannot be imported in KWD/BHD (`Profile::CURRENCIES`
   has 10 currencies). 0-decimal JPY works: `100` accepted, `100.50` refused. Potential product gap for any engine that
   stores amounts in minor units: the app's unit is "2 decimals or fewer", not the ISO exponent.
5. **Interrupted `StatementPostJob`** leaves the first N postings in place (no rollback); a retry completes the rest
   and a second retry changes nothing (idempotent), so the job is safe to re-run. Note: turning a book into a
   business book posts the whole ledger synchronously (`book.update!`), which is why the scenario removes the
   statement's journal rows first (raw delete, documented in the code).
6. **Interrupted import** after its rows were written but before commit leaves no statement and no entries (atomic).
   In a batch, an invalid file fails alone; neighbours import.
7. **Duplicates:** the same file twice is refused ("already been imported"); two identical purchases in one file are
   both stored; an overlapping file stores only genuinely new rows (3 of 4 skipped); the same receipt twice returns
   the existing receipt; the recurring poster is idempotent (`[3, 0]`).
8. **Concurrency (4 threads x 8 rounds, small size): 32/32 operations succeeded, no lost or duplicated entry, Oracle
   equals the app.** The per-user row lock (`User#with_lock` in `Ledger#locked`) serializes writers, so this scenario
   mainly proves that. It will not by itself reveal races in an engine's own materialization; a future engine must add
   its own interleavings (e.g. a reader thread during writes).

No product bug was found; nothing was changed in product code.

## 6. Limitations

* The bed is raw SQL: it bypasses `Ledger`, audit events, the importer and callbacks. Its figures are the Oracle's,
  not an independent shadow. Scenario operations on top of it are real.
* Imported rows are immutable in `Ledger#update`, so historical corrections target manual accounts; imported-row edits
  (display fields only) are not generated.
* Large sizes only run the same assertions; per-size scenario operations stay small (tens of entries) on purpose.
* Dates are relative to `finance_today`; a run across midnight in the user's time zone could differ (**ASSUMPTION**,
  pass `today:`).
* The Oracle restates rules from the code on 2026-12-08; if `Amounts::Sql` changes the Oracle must change on purpose.
* Concurrency tests commit data and require `use_transactional_tests = false`; an aborted run can leave a
  `consistency-*@example.com` user behind in the scratch database (remove with `Scenarios.cleanup` or drop the DB).
* Receipt ingestion here uses confirmed `fields:` without a file, so the file sha256 duplicate path (`find_existing(sha256)`)
  is **ASSUMPTION**; duplicates are detected through `client_request_id`.
