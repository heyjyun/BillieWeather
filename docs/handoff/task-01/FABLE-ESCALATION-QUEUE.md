# Task 01 escalation queue

Problems found during the preparation campaign (2026-12-08) that need design work rather than a routine fix, ordered
by how much of Task 01 depends on them. Each entry gives the evidence, constraints already known, and the open
choice. Nothing here proposes an architecture; the choices are listed so the design can start from them.

Labels: VERIFIED = read in code or reproduced (evidence cited); ASSUMPTION = not proven.

## Resolved during preparation (no escalation needed)

| Item | Resolution |
| --- | --- |
| Data deletion cleared forecast cache prefix `v1` while the live key is `v2` (DATABASE-ARCHITECTURE-INVENTORY R4) | Fixed in 29b6d862: one constant `CashFlowForecast::PROPHET_CACHE_NAMESPACE`, deletion clears it and the legacy prefix; tests pin it |
| Statements page rendered every statement | Server-side pagination, 3d43043b and 7ea6ec69 |

## Q1. There is no reliable "this user's money changed" signal (blocks any persisted summary)

- VERIFIED: no triggers, views or version columns exist in PostgreSQL (DATABASE-ARCHITECTURE-INVENTORY §0, §3, §9);
  only `finance_report_definitions.lock_version`.
- VERIFIED: what the app uses today, and where each one misses changes: `finance_profiles.updated_at` via
  `touch_all`, `MAX(updated_at)` stamps in the forecast key and insight staleness, the client-sync SHA. These are listed
  in FINANCIAL-MUTATION-INVENTORY §2. 29 write paths bypass callbacks and/or `updated_at` (§1), including
  `sync_kinds_for_category!` (`transaction.rb:114-118`, kind changes with no `updated_at`), `Ledger#purge` (hard delete,
  no touch), the client upload `create_statement` (no touch, no `finish_import!`), `OfficialAccountSync::Dataset`,
  `DataDeletion`, the `bank_accounts.update_all` calls.
- Constraints (VERIFIED): `db/schema.rb` cannot carry triggers, so the test DB and any schema-loaded environment would
  silently lack them (PERFORMANCE_ARCHITECTURE.md, "Deferred"); `ops/migration_safety.rb` stops the Development update
  for trigger/function creation (non-additive by its allowlist); the Tauri client has its own SQLite ledger with 195
  triggers and download-only sync without cursors or tombstones (DATABASE-ARCHITECTURE-INVENTORY §5.3, R12).
- Open choice: where the signal lives (DB triggers vs a single Rails chokepoint vs both), how schema-loaded databases
  are kept honest (`structure.sql` vs boot-time installer check), fail-safe when the signal is missing, coverage of new
  FIE tables (CROSS-CAMPAIGN-DEPENDENCIES §6).

## Q2. The same figure is computed by several code paths that are not tested to agree

- VERIFIED (FINANCIAL-CALCULATION-INVENTORY §14): account balance has 7 readers (D1). `BankAccount.balances_for`
  ignores statement-based balances, which `OverviewData#balances` uses. "Cash balance" is switched 5 ways with
  different conditions (D2). Net worth has 8 implementations with different components (D3). The liquid-account list is
  written 4 times (D11). The posted/basis amount rules appear in SQL, Ruby, TypeScript and the Tauri client (D6).
- The consistency oracle (`test/consistency/support/oracle.rb`) agrees with `balances_for` and `BankAccount#balance` in
  every scenario. `OverviewData` differs only by the liability-statement sign convention (TEST-INFRASTRUCTURE §5.2).
- Open choice: which implementation is canonical for each figure, which differences are intended (questions in
  FINANCIAL-CALCULATION-INVENTORY §19), and whether a materialized engine replaces readers or sits behind
  `AccountFacts`.

## Q3. Statement figures and ledger figures can disagree, and statements lack period data

- VERIFIED: a back-dated entry before a statement cutoff moves the ledger but not the statement's closing balance
  (TEST-INFRASTRUCTURE §5.3, `Oracle#statement_drift`). `finance_statements.transaction_count` is never updated after
  deletions (DB R7). Statements have no opening balance or period (STATEMENT-DATA-INVENTORY §0, §6). Statement import
  writes no AuditEvent, and the duplicate detector's `reference` is always nil.
- Open choice (product plus design): which source wins for statement-backed accounts after a correction, and what a
  statement must record so the reconciliation can be checked.

## Q4. Composite `ON DELETE SET NULL` foreign keys abort deletes

- VERIFIED and reproduced in PostgreSQL 18 (DB R1): `fk_finance_transactions_settled_into_owner` (`db/schema.rb:3277`)
  nulls both `settled_into_id` and `user_id`, and `user_id` is NOT NULL, so deleting a referenced row fails. Two more
  constraints have the same shape. App paths clear the column first (`settlements/recorder.rb:103`,
  `transaction.rb:276`, `data_deletion.rb:44`), so this is a latent trap for any new writer or SQL maintenance.
- Constraint: the fix is `ON DELETE SET NULL (settled_into_id)` (PostgreSQL 15+), which `schema.rb` does not emit.
  This is the same representation problem as Q1, so decide it together with Q1. The migration is non-additive
  under `ops/migration_safety.rb`.

## Q5. Three-decimal currencies cannot be represented, and minor units are handled inconsistently

- VERIFIED: `Fx::Registry::UNITS` gives KWD/BHD 3 decimals, but `finance_transactions.amount` is `numeric(15,2)`. The
  ledger refuses `1.234` KWD, and the opening-balance validator uses `min(2, places)` (TEST-INFRASTRUCTURE §5.4).
  `OverviewData#cents` / `AccountTableData#cents` multiply by 100 at the JSON edge (`overview_data.rb:147`). That
  round-trips for JPY (the client divides by 100) but would drop the third decimal. Fixed assets, crypto and the forecast
  hard-code `round(2)` (FINANCIAL-CALCULATION-INVENTORY §11, D12). `insert_all!` imports skip `amount_has_cent_precision`
  (DB R5).
- Tied to OCR owner decision OD-1 (KRW/BHD/KWD). A materialization engine that stores minor units must pick the unit
  rule first.

## Q6. Reads write, and the stored cash balance is only as fresh as the last page view

- VERIFIED: `BalanceSync.call` runs on every finance HTML page load (`base_controller.rb:185`). It may take the
  per-user lock and write `finance_profiles.current_balance` (DB R14). The dashboard JSON path skips it. The forecast
  and `Snapshot#to_h` read the stored value, while ReadHandlers, Report and FIE read the live summary
  (FINANCIAL-CALCULATION-INVENTORY D10).
- Open choice: whether `current_balance` remains a contract or becomes derived data under the engine (§19 question 2).

## Q7. Concurrency and isolation

- VERIFIED: writers serialize on `User#with_lock` (`ledger.rb:341-342`). 32 of 32 concurrent operations were
  consistent (TEST-INFRASTRUCTURE §5.8). There are no row versions, so two tabs saving the same entry lose an update
  silently (DB R3). Ledger reads run at READ COMMITTED across separate statements (DB R15, ASSUMPTION about practical
  impact); a `BillieQueryPipeline` batch is one implicit transaction, i.e. one snapshot (PERFORMANCE-CLOSURE §4).
- The test scenario only proves the lock. An engine needs its own interleavings, for example a reader during writes or
  a job mid-recompute.

## Q8. Asynchronous journal posting is eventually consistent and skipped by bulk writes

- VERIFIED: `after_commit :schedule_accounting_post` runs only for business books (`journal_source.rb:14`).
  `insert_all!` paths skip it (mutation §1 rows 1-2). Statement post-enqueue errors are rescued and only logged
  (`statement.rb:4-11`, DB R6). An interrupted `StatementPostJob` is safe to retry, and a retry is idempotent
  (TEST-INFRASTRUCTURE §5.5).
- Open choice: whether the journal is in Task 01's scope (§19 question 3).

## Q9. FX rate-sheet selection differs by consumer

- VERIFIED: `LedgerValues` and `Fx::History` drop sheets older than 7 days; Portfolio, `FixedAssets::Converter` and
  `AccountTableData` do not. `Fx::Store.latest(on:)` can change for a past date when a newer sheet is inserted, unless
  the caller pins it (FINANCIAL-CALCULATION-INVENTORY D5, §13).
- Relevant to any cached converted figure: the cache key must include the sheet actually used.

## Q10. Inputs for a canonical BillieWeather Statement Format

- VERIFIED (STATEMENT-DATA-INVENTORY §0, §10):
  - A canonical type already exists in TypeScript: `packages/finance-core/src/universal/schema.ts`, "Financial Data
    Schema v1", used only by the device apps.
  - There are three CSV parsers and two PDF text extractors.
  - Original statement files are never stored.
  - Device-side row provenance (`source_ref`, `source_raw`, `parse_confidence`, `balance_cents`, `bank_reference`) is
    dropped on upload.
  - The account key is SHA-256 on Rails but plaintext on the device.
  - The report CSV export cannot be re-imported (header aliases collide; ASSUMPTION, by code reading).
  - The OCR docintel IR (H1) and the H2 shadow verdict are not wired to any flow.
- Open choice: extend, replace or ignore Schema v1, and the provenance the server must keep.

## For the original Performance agent

No genuinely difficult performance problem was found. The deferred `finance_data_versions` design (Performance)
is Q1 above; Task 01 takes it over. The remaining items are routine and stay with the Performance campaign
(PERFORMANCE-CLOSURE §7):
1. `billie_command/observability/retention.rb:34,51` uses a session-level `pg_try_advisory_lock` on a pooled
   connection; under transaction pooling the lock and unlock can run on different server connections (ASSUMPTION, not
   reproduced). It should become a transaction-level lock. This is not a money table.
2. `prepared_statements: false` is keyed on the substring `-pooler.` in `DATABASE_URL` (`config/database.yml:30-31,
   83-84`). An explicit flag would be safer. Change it only together with the Neon verification.
3. Neon pooler verification of `BillieQueryPipeline`: blocked by owner action (no Neon development credentials on this
   Mac). Steps are in PERFORMANCE-CLOSURE §6.
