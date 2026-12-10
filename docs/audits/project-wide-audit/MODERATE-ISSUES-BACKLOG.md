# Moderate issues backlog

Generated 2026-12-09 from `FINDINGS-REGISTER.json` with verification overrides applied (see `CONFIRMED-DEFECTS.md`). Scope: every L2 item, and every L1 item that R5 did not fix. Each entry quotes the auditor fields (root cause = finding description, solution = proposed remediation, acceptance = the finding's "expected" behavior). Effort is derived from complexity (L1 = S, L2 = M) and is an estimate, not a measurement. Trade-offs are limited to what the auditors recorded (regression risk and ownership); no extra analysis was added.

Rules that apply to all items: main-only; claim paths with `ops/main-commit.sh claim <label> <path>` before editing; no commit to `main` while the migration cutover window C0-C9 is open; never edit or renumber a migration already on `main`; every change needs a regression test for the reproduction in the finding.

## Excluded: Fable candidates

The register flags these as Fable candidates. The K-task numbers (K1 sync, K2 valuation, K3 parity, K5 merchant identity, K6 client data layer) are not recorded in the register, so the mapping to K-ids is left to the Director. See FABLE-TASK-BACKLOG.md for: PWA-001 (A01A02-01), PWA-014 (A03-A15-04), PWA-028 (A04a-07), PWA-075 (A07-02), PWA-077 (A07-04), PWA-103 (A09-A10-07), PWA-165 (A16-01), PWA-167 (A16-03), PWA-170 (A16-06), PWA-191 (R3a-01). Other items on the same topics (for example the R3a sync findings PWA-192..PWA-201, FX valuation PWA-035/036, Rails-versus-device parity PWA-024..PWA-027) stay below until the Director strikes them.

## Summary

- L2 items detailed: 67
- L1 items (not fixed in R5): 59
- L3/L4 items without a Fable flag: 14 (appendix)
- Fixed uncommitted in R5 and therefore excluded: PWA-037, PWA-067, PWA-069, PWA-086, PWA-090, PWA-097, PWA-141, PWA-205, PWA-209
- Refuted and excluded: PWA-154, PWA-058

## Part A. L2 items by domain

### A02 Code quality

#### PWA-010 / A01A02-10: Many fire-and-forget `.catch(() => undefined)` in the client UI
- Severity / complexity: info / L2 (unverified, auditor confidence: low, kind: improvement)
- Location: clients/universal/src/components/NextStep.tsx:37, clients/universal/src/components/NextStep.tsx:99, clients/universal/src/components/BudgetDraftWorkspace.tsx:29, clients/universal/src/components/CategoryTree.tsx:51
- Root cause: Several user-triggered writes ignore failure silently (e.g. CategoryTree setCategoryExpanded, localBackend.updateAccount note, saveRemembered chain, sync() after saveAssistantChoice). Some are documented as best-effort (tax/useTax.ts:71 comments it); others are not, so a failed local-first write is invisible to the user.
- Proposed solution: Audit each site; surface an error/retry state for writes that change user data (localBackend.ts:230 note save, useAccount remember).
- Affected components: clients/universal/src/components/NextStep.tsx:37
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria:  A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A03 Database integrity

#### PWA-013 / A03-A15-03: Composite ON DELETE SET NULL foreign keys null user_id (NOT NULL): deleting a matched transaction fails
- Severity / complexity: medium / L2 (after verification: Executed generic proof in raw/A03-A15.json (TEMP table inside BEGIN..ROLLBACK on local...)
- Location: db/schema.rb:3269, db/schema.rb:3323, db/schema.rb:3391, db/schema.rb:1496
- Root cause: Three FKs are composite (x_id, user_id) -> (id, user_id) with `on_delete: :nullify` and no column list. PostgreSQL then sets BOTH referencing columns to NULL, and user_id is NOT NULL, so the referenced row can never be deleted while referenced. For settled_into the app works around it (Transaction before_destroy -> Recorder.release_for_removal! clears settled_into_id; DataDeletion line 44 clears it first), which shows the FK action is known-broken.
- Proposed solution: New migration replacing each FK with `ON DELETE SET NULL (matched_transaction_id)` (PostgreSQL 15+ column list; Neon and local PG18 both support it), via execute since Rails has no DSL for it; keep the app-side clears as defence in depth. Add a model test that deletes a matched transaction.
- Affected components: fk_finance_forecast_assumptions_matched_transaction_owner, fk_finance_receivable_collection_events_snapshot_owner, fk_finance_transactions_settled_into_owner
- Trade-offs and risk: regression risk low (auditor). Financial impact: No corruption (the transaction rolls back), but statement/transaction deletion and data-deletion requests can fail; ordering inside DataDeletion delete_all also depends on this.
- Dependencies: Task 01 finance materialization (claude-eeacfe1b) owns db/schema.rb; coordinate the migration claim Status: backlog.
- Effort: M
- Acceptance criteria: Deleting a transaction nulls only matched_transaction_id / settled_into_id / prediction_snapshot_id. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-019 / A03-A15-09: Dimension sync tombstone-by-absence also deletes local budgets of a name-matched, device-created project
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: hypothesis)
- Location: clients/universal/src/services/webSync.ts:234-265, clients/universal/src/services/webSync.ts:275-279
- Root cause: A device-created project (remote_id NULL) whose name matches a website project (case-insensitive) is linked by setting remote_id. If the website project is later deleted, the full-download absence rule removes the local project, nulls project_id on local transactions and runs `DELETE FROM budgets WHERE project_id = $1`, destroying budgets that were only ever created on the device.
- Proposed solution: Remember that the row was adopted by name (origin flag) and on remote absence unlink (remote_id = NULL) instead of deleting; or keep budgets and clear only the project link.
- Affected components: dimensionMergeStatements, applyWebDimensions
- Trade-offs and risk: regression risk low (auditor). Financial impact: Loss of local budget plans (no ledger rows).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Device-originated data is not destroyed by a website deletion of a merely name-matched row, or the user is asked. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A04 Financial correctness

#### PWA-023 / A04a-02: Admin account transfer (OfficialAccountSync) drops the multi-currency lifecycle: settled_into rows revive, pending/cancelled rows become...
- Severity / complexity: medium / L2 (after verification: CONFIRMED (V1 C2, scratch test: live count 2 to 3, sum -70 to -120);)
- Location: app/services/official_account_sync/catalog.rb:25-26, app/services/official_account_sync/dataset.rb:69-87, db/schema.rb (finance_transactions: bank_posting_status default 'posted', settlement_status default 'not_required'), app/models/finance/transaction.rb:54-56
- Root cause: The transactions dataset exports only uuid..confirmed_fx; it omits bank_posting_status, settlement_status, reconciliation_status, settled_amount, settled_currency, settled_on, settled_into_id, original_amount, original_currency, payment_instrument_id, and there are no datasets for settlements, settlement_allocations, account_currency_ledgers or payment_instruments. write! uses insert_all!, so the destination rows get column defaults (posted / not_required / settled_into_id NULL).
- Proposed solution: Add the lifecycle columns (settled_into_id as a 'transactions' reference) and Settlement/SettlementAllocation/AccountCurrencyLedger/PaymentInstrument datasets to the catalog, or refuse export when any row of the user has non-default lifecycle state; add a round-trip test asserting identical Transaction.included sums and BankAccount#balance.
- Affected components: OfficialAccountSync::Catalog::TABLES['transactions'], OfficialAccountSync::Dataset#write!
- Trade-offs and risk: regression risk medium (auditor). Financial impact: Double-counted spending and wrong card/account balances for any transferred account that used settlements, pending entries or cancellations.
- Dependencies: none recorded; unowned paths (claim before editing) Status: owner decision OD-A2 (default: note only; do not run the sync).
- Effort: M
- Acceptance criteria: Same live set, same balances and same income/expense totals on both sides of a transfer (or the transfer refuses data it cannot carry). A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-024 / A04a-03: Native Overview / NextStep / AI context / commands count cancelled entries and use recorded instead of settled amounts and currency...
- Severity / complexity: medium / L2 (unverified, auditor confidence: high, kind: defect)
- Location: clients/universal/src/overview/local.ts:13-23,44-57, packages/finance-core/src/snapshot.ts:11, clients/universal/src/services/store.ts:84-104, clients/universal/src/services/ledger.ts:2166-2190
- Root cause: The device's Overview income/expense flow (and the NextStep, AI-context and command readers that reuse localSources/isCounted) are built from the Transaction shape from TRANSACTIONS_SQL/toTransaction, which carries neither bank_posting_status nor settled_amount/settled_currency. isCounted only checks excluded and kind. So on the device: a cancelled entry still counts as spending;
- Proposed solution: Feed localSources from ledgerEntries()/DenominatedEntry (or extend TRANSACTIONS_SQL/toTransaction with bank_posting_status, settled_amount, settled_currency and make isCounted/currencyLookup honour them); add a parity fixture shared by Rails OverviewData#flow and the local aggregate.
- Affected components: localSources.aggregate, currencyLookup, isCounted, toTransaction, FinanceLedger#ledgerEntries
- Trade-offs and risk: regression risk medium (auditor). Financial impact: Misstated income/expense/savings rate on the native dashboard and in AI/assistant answers for multi-currency or cancelled entries.
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Overview, NextStep, AI context and Reports agree with each other and with Rails: settled entries count at the settled amount in the settled currency; cancelled entries never count. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-025 / A04a-04: Import dedupe stored-row set differs between Rails and the device (manual, pending and unsettled rows)
- Severity / complexity: medium / L2 (unverified, auditor confidence: high, kind: defect)
- Location: app/services/finance/duplicate_detector.rb:25-39, clients/universal/src/services/store.ts:941-947, clients/universal/src/services/store.ts:1617-1619
- Root cause: The pure detector is shared (dedupe-cases.json), but the rows it compares against are not. Rails: every non-deleted, non-superseded row except receipt entries and except rows that are pending or not settlement-free (manual and recurring entries included). Device: every non-deleted row except entry_origin 'manual' (recurring entries and pending/unsettled rows included). Consequences: a typed manual entry whose description equals the bank's (e.g.
- Proposed solution: Define the stored-row selection once (schema 'dedupe' section or a fixture with entry_origin/lifecycle variants) and make both queries implement it; decide explicitly whether manual entries may absorb bank rows (Rails behaviour) or must be reconciled (preferred: review verdict, never automatic).
- Affected components: Finance::DuplicateDetector.stored_rows, FinanceStore#dedupeIndex
- Trade-offs and risk: regression risk low (auditor). Financial impact: Possible double-counted expense on one platform, or a silently skipped bank row on the other.
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: The same file against the same ledger yields the same import on web and native. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-035 / A04b-01: Local (SQLite) FX archive keeps only the newest 32 sheets and never pins any, so native reports and dated net worth cannot value...
- Severity / complexity: medium / L2 (unverified, auditor confidence: high, kind: defect)
- Location: clients/universal/src/services/fxCache.ts:21-34, clients/universal/src/hooks/useFx.ts:67, app/controllers/client_api/v1/fx_controller.rb:11-17, clients/universal/src/services/fxLedger.ts:70-86
- Root cause: The client API sends only the 32 most recent sheets (order effective_on desc, limit 32). FxCache.saveBatch stores them unpinned (pinned defaults to false and no caller passes true), then in the same transaction runs `DELETE FROM fx_snapshots WHERE pinned=0 AND id NOT IN (... LIMIT 32)`. A grep finds no code path that sets pinned=1. The architecture doc says native SQLite keeps 'the newest 32 unpinned revisions plus pinned evidence', and that 'Native reports, dated net worth ... and offline valuations use SQLite'.
- Proposed solution: Option 1: pin the sheets that local entries and month-ends need. After download, request sheets by date for the distinct entry dates and month-ends that have no sheet within 7 days (a new archive parameter `dates=`), then save them with pinned=true. Option 2: drop the 32-row prune for archive batches and keep every sheet. Sheets are small and public, and SQLite can hold one per business day for decades. Either way, add a Vitest that values a 90-day-old EUR entry.
- Affected components: FxCache#saveBatch, FxCache#asOf, valueEntries, valueLocalPosition, ClientApi::V1::FxController#show
- Trade-offs and risk: regression risk low (auditor). Financial impact: Native (Mac app) reports, budgets and net-worth history become incomplete for any foreign-currency activity older than about 6 weeks.
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: A EUR expense from 2026-09-15 in a USD native report is valued at the 2026-09-15 reference rate, as Rails LedgerValues does. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-046 / A04c-01: Cash-flow forecast deducts every past unposted recurring occurrence again (forecast_only / confirm_before_recording / smart_match-pending...
- Severity / complexity: medium / L2 (after verification: CONFIRMED (V1 C3, scratch test) + executed probe in raw/A04c.json (day0 -2000, last -3000))
- Location: app/services/finance/cash_flow_forecast.rb:363-372, app/services/finance/cash_flow_forecast.rb:286-305, app/models/finance/recurring_rule.rb:47-54, app/services/finance/recurring_poster.rb:33-34
- Root cause: occurrence_dates adds rule.due_dates(today) (every occurrence from next_on up to today) to the forecast and folds each one into today's bucket (applied_on = [date, today].max). next_on only advances when RecurringPoster posts, but RecurringPoster skips forecast_only and confirm_before_recording rules entirely (`next if only_on.nil? && rule.never_auto_post?`) and stops (without advancing) on a smart_match :pending occurrence.
- Proposed solution: In the forecast, count overdue occurrences only for rules that actually post (auto_record/smart_match with outcome :none) and cap overdue look-back (e.g. one period); for forecast_only rules project only date > today. Alternatively advance next_on for forecast_only rules as time passes. Add a regression test with a forecast_only rule started months ago.
- Affected components: Finance::CashFlowForecast#occurrence_dates, Finance::CashFlowForecast#recurring_projection, Finance::RecurringRule#due_dates, Finance::RecurringPoster#call
- Trade-offs and risk: regression risk medium (auditor). Financial impact: Projected cash balance understated by (number of elapsed periods x amount) for every forecast_only / confirm_before_recording rule, every loan repayment rule whose payments are not recorded through...
- Dependencies: FIE V2 (branch fie-v2-forecast, app/services/finance/forecasting/extractor.rb) reuses the same logic; main's cash_flow_forecast.rb itself is unclaimed Status: backlog.
- Effort: M
- Acceptance criteria: Day-0 balance 10000; only genuinely future occurrences (and at most explicitly-unpaid overdue ones the person has not settled) affect the projection; forecast_only rules contribute future occurrences only. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-047 / A04c-02: Canonical forecast double-counts receivable income: baseline income average includes past invoice payments while open invoices are also...
- Severity / complexity: medium / L2 (after verification: CONFIRMED (V1 C4, static verification against ForecastLayer contract))
- Location: app/services/finance/cash_flow_forecast.rb:46-48, app/services/finance/cash_flow_forecast.rb:127-139, app/services/finance/cash_flow_forecast.rb:313-336, app/controllers/finance/forecast_controller.rb:4-6
- Root cause: With fold_expected_collections: true (Forecast page primary view and .canonical used by Ask Billie, forecast.run, Next Step) the probability-weighted outstanding amount of open invoices is added to the balance, but the statistical baseline (linear/Prophet/Chronos daily income) is still computed from history that includes the ledger income rows of past invoice payments.
- Proposed solution: When fold_expected_collections is true, default excluded_income_ids to ReceivablePayment.forecast_exclusions(user, as_of: today) (and include them in the Prophet cache key, as already done for exclusions). Add a test.
- Affected components: Finance::CashFlowForecast.canonical, Finance::CashFlowForecast#fold_expected_collections, Finance::ReceivablePayment.forecast_exclusions
- Trade-offs and risk: regression risk medium (auditor). Financial impact: Projected balance overstated by up to the probability-weighted open receivables within the horizon for users who track invoices.
- Dependencies: FIE V2 may replace this forecast path (fie-v2-forecast); check its extractor for the same seam Status: backlog.
- Effort: M
- Acceptance criteria: Receivable income counted once: either via the baseline or via expected collections (exclude matched receivable payments from the baseline when folding collections). A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-048 / A04c-03: Budget rollover policy carry is applied by notifications but ignored by the budget status shown on the page, to Billie and in reports
- Severity / complexity: medium / L2 (after verification: CONFIRMED (V1 C5, scratch test: status over/-50 vs available 600))
- Location: app/models/finance/budget.rb:180-193, app/models/finance/budget.rb:201-223, app/services/finance/budget_history.rb:88-99, app/services/finance/budget_notifications.rb:93-100
- Root cause: BudgetHistory#current computes available = planned + carry_out of the previous closed period (rollover_policy surplus/deficit) and BudgetNotifications#evaluate alerts against that available. Budget#status_on and #method_status (used by the Budgets page, the JSON payload, AI financial reads and report facts) compute Domain.budget_status(spent, amount) with no carry at all. With rollover enabled the two disagree: e.g.
- Proposed solution: Have status_on/method_status take carried_in from the last adjacent closed BudgetPeriod (as BudgetHistory#current does) and pass limit = available_with_carry; or route the page through BudgetHistory#current. Add a parity test.
- Affected components: Finance::Budget#status_on, Finance::Budget#method_status, Finance::BudgetHistory#current, Finance::BudgetNotifications#evaluate
- Trade-offs and risk: regression risk medium (auditor). Financial impact: Budget remaining/over status misreported whenever rollover is enabled; conflicting alerts vs displayed status.
- Dependencies: none recorded; unowned paths (claim before editing) Status: backlog.
- Effort: M
- Acceptance criteria: One definition of a period's available amount (planned + carry, per §7/§6.2) used by status, method status, Billie and notifications. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-049 / A04c-04: Envelope rollover is a static per-label value applied to every period forever (next_envelope_rollover is never called)
- Severity / complexity: medium / L2 (unverified, auditor confidence: high, kind: defect)
- Location: app/models/finance/budget.rb:11, app/models/finance/budget.rb:351-357, app/services/finance/budget_actions.rb:369-382, app/services/finance/budget_methods.rb:222-223
- Root cause: method_inputs['envelope_rollover'] is documented as 'carried in from the previous period' but is stored without any period key and read by envelope_inputs for whatever window is being evaluated. Nothing resets or recomputes it at a period boundary (BudgetMethods.next_envelope_rollover exists but has no caller). A $50 rollover entered in January is added to the envelope's available amount in February, March and every later month; it also affects envelope transfers (BudgetActions#transfer uses the same status).
- Proposed solution: Key envelope_rollover by period start (like period_overrides) and consume it in BudgetHistory#close_due_periods, or derive it per line from the previous closed period using next_envelope_rollover and rollover_policy.per_line; unify with A04c-03.
- Affected components: Finance::Budget#envelope_inputs, Finance::BudgetActions#set_envelope_rollover, Finance::BudgetMethods.next_envelope_rollover
- Trade-offs and risk: regression risk medium (auditor). Financial impact: Envelope available/remaining overstated (or understated for negative carry) in every period after the one intended; cumulative.
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Rollover applies to the period it was carried into (keyed by period start) or is recomputed from the previous period's remainder. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-195 / R3a-05: Receipt match supersedes a receipt entry that has a confirmed settlement without reversing it: the retired bank row and the entry both...
- Severity / complexity: medium / L2 (after verification: PARTIAL (V3 E2: mechanism confirmed by Rails probe with forced pending state;)
- Location: app/services/finance/receipt_reconciler.rb:316-335, app/services/finance/settlements/device_review.rb:85-87, app/services/finance/settlements/reconciler.rb:19-20, app/services/finance/settlements/recorder.rb:209-215
- Root cause: A receipt entry E (entry_origin 'receipt', manual? true) recorded on a bank account whose currency differs from the receipt currency gets pending/unsettled from default_lifecycle. The automatic Reconciler excludes receipt entries. DeviceReview#pending does not, so the device settlement review (and record! with a source row) can attach a settlement to E and retire bank row S (S.settled_into_id = E).
- Proposed solution: In link!, call Settlements::Recorder.release_for_removal!(own, detach_evidence: false) before superseding (as Ledger#delete does), or raise Invalid 'entry_settled'. Add `.where.not(entry_origin: 'receipt')` to DeviceReview#pending (and the web reconciliation equivalent). Add a regression test.
- Affected components: Finance::ReceiptReconciler#link!, Finance::Settlements::DeviceReview#pending, Finance::Settlements::Recorder.retire!
- Trade-offs and risk: regression risk medium (auditor). Financial impact: Spending and balances understate by the settled bank posting. This is a financial misstatement.
- Dependencies: none recorded; unowned paths (claim before editing) Status: backlog.
- Effort: M
- Acceptance criteria: Superseding an entry releases (reverses) its settlements first, or the match is refused while the entry is settled. Settlement review should exclude receipt entries the same way the Reconciler does. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-030 / A04a-09: Re-importing an overlapping statement brings back rows the person moved to the trash
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: hypothesis)
- Location: app/services/finance/duplicate_detector.rb:31, clients/universal/src/services/store.ts:942
- Root cause: Both stored-row queries filter deleted_at IS NULL. If a person trashed an imported row (e.g. a bank duplicate they cleaned up), a later statement file that overlaps that period re-imports it as 'new' and it counts again; the trash copy stays too.
- Proposed solution: Include trashed imported rows in the stored set and return a 'review: previously_deleted' verdict; add to dedupe-cases.json.
- Affected components: Finance::DuplicateDetector.stored_rows, FinanceStore#dedupeIndex
- Trade-offs and risk: regression risk low (auditor). Financial impact: Rows the person removed return to totals and balances.
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: A trashed bank row is recognized (duplicate or review), not re-added silently. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-036 / A04b-02: Net-worth and point-in-time valuations accept a rate sheet of any age (no 7-day bound), unlike ledger valuations, and the historical...
- Severity / complexity: low / L2 (after verification: PARTIAL (V1 C6: behavior reproduced with a 400-day-old sheet, but documented in...)
- Location: app/services/finance/fx/portfolio.rb:44, app/services/finance/fx/ledger_values.rb:68, app/services/finance/fx/history.rb:13, app/services/finance/reports/fact_provider.rb:149-157
- Root cause: LedgerValues#convert, History#convert and the native valueEntries discard a sheet whose effective_on is more than 7 days before the valuation day, which yields missing_rate. Portfolio#value (net worth, available funds, every historical net-worth point through LedgerReport#net_worth), FixedAssets::Converter, MarketData::Valuation, Report#in_reporting_currency and the native valueLocalPosition use `store.latest(on:)` with no bound. Valuation#calculate still converts and only adds a per-row `stale_reference` warning.
- Proposed solution: Put the 7-day bound in one place (Store#latest(on:, max_age: 7) or Valuation) and use it everywhere, including TS valueLocalPosition. Alternatively, keep the sheet but promote stale_reference to a total-level `stale` count in Valuation#position and propagate it through LedgerReport#with_asset_values and FactProvider#balance_points, plus the TS mirror. Consider backfilling month-end dates in pending_history. This needs a design note because Task 01 materialization relies on LedgerValues' current semantics.
- Affected components: Finance::Fx::Portfolio#value, Finance::Reports::FactProvider#balance_points, Finance::FixedAssets::Converter, Finance::MarketData::Valuation, valueLocalPosition
- Trade-offs and risk: regression risk medium (auditor). Financial impact: Historical net worth and FX attribution can be misstated by the currency move between the stale sheet and the valuation day, with no total-level flag.
- Dependencies: Task 01 (claude-eeacfe1b) owns app/services/finance/fx/ledger_values.rb (reference only; it is the correct side). The proposed changes are in unowned files. Status: backlog.
- Effort: M
- Acceptance criteria: One staleness policy for every valuation path. Beyond the bound a holding is either 'missing' or explicitly 'stale' at the total level, and the flag survives into the net-worth series. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-041 / A04b-07: One currency moving more than 50% rejects the whole Frankfurter batch (fallback ECB covers about 30 currencies), and history backfill runs...
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: hypothesis)
- Location: app/services/finance/fx/synchronizer.rb:9-12, app/services/finance/fx/synchronizer.rb:58-70, app/services/finance/fx/providers.rb:63-91
- Root cause: validate! raises `abnormal_change_<code>` for the whole sheet when any shared currency's USD-relative ratio falls outside 2/3..3/2 against the previous sheet within 7 days. A real devaluation (for example ARS in December 2023, more than 50%) would make Frankfurter unavailable for every currency. The ECB fallback lacks ARS and most of the 165 registry currencies, so it passes.
- Proposed solution: Quarantine per currency: drop the offending quote and record it in sync-state errors. Also run pending_history when the latest status is :cached.
- Affected components: Finance::Fx::Synchronizer#validate!, Finance::Fx::Synchronizer#sync_with_history
- Trade-offs and risk: regression risk medium (auditor). Financial impact: Missing or outdated rates for many currencies during genuine large moves, which are exactly the moments revaluation matters. Shows as missing or stale, not as a wrong number.
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: A single implausible quote is quarantined (dropped from the sheet with a warning) while the rest of the batch is kept. History backfill does not depend on the latest batch. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-192 / R3a-02: Download read-then-write race overwrites the person's concurrent edits to web copies (category, merchant, project, tags);
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: defect)
- Location: clients/universal/src/services/store.ts:1610, clients/universal/src/services/store.ts:1653-1670, clients/universal/src/services/store.ts:1753, clients/universal/src/services/webSync.ts:329-357
- Root cause: applyWebData snapshots all web copies (SELECT *) and decides 'keepLocal' from locally_modified at read time. It then awaits several more IPC queries before sending the batch. applyWebTransactionDimensions is worse: it reads locally_modified once, then runs one awaited SELECT per transaction for transaction_tags inside the loop (thousands of IPC round trips), and only then writes.
- Proposed solution: Add 'AND locally_modified = 0' (and for the description, a user_locked_fields check) to every download UPDATE/DELETE of transactions and transaction_tags. Fetch the existing tags in one query before the loop. Optionally compare updated_at captured at read time inside the write.
- Affected components: FinanceStore#applyWebData, applyWebTransactionDimensions
- Trade-offs and risk: regression risk low (auditor). Financial impact: Loss of user classification edits (category, project, tags, exclusion), which feed budgets, reports and tax review on the device.
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: The person's own edit always wins over a website download (the documented rule). A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-199 / R3a-09: Settlement reversal does not restore the pre-settlement lifecycle exactly (always pending/unreconciled);
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: hypothesis)
- Location: app/services/finance/settlements/recorder.rb:68-87, app/services/finance/settlements/recorder.rb:247-264, clients/universal/src/services/localSettlements.ts:305-318
- Root cause: reverse! calls refresh! with final: nil. With no allocations left it writes bank_posting_status='pending' and reconciliation_status='unreconciled' regardless of the earlier values (DeviceReview#pending accepts 'posted' entries too). With allocations left it marks the entry 'settled' only if the Resolver shows the original covered.
- Proposed solution: Store the prior lifecycle (or an allocation 'final' flag) on the settlement/allocation and restore from it.
- Affected components: Finance::Settlements::Recorder#refresh!, reverseLocalSettlement
- Trade-offs and risk: regression risk low (auditor). Financial impact: Possible reopened entry and later double settlement in an edge case. Totals stay conserved.
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Reversal restores the statuses captured when the settlement was recorded, or persists 'final' per allocation. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A06 Frontend UX

#### PWA-070 / A06-04: Several page-level data reads have no error handling or stale-response guard (silent failure, out-of-order results shown as current)
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: defect)
- Location: clients/universal/src/pages/Transactions.tsx:73, clients/universal/src/pages/Transactions.tsx:76, clients/universal/src/pages/Transactions.tsx:77, clients/universal/src/pages/Import.tsx:97
- Root cause: Local-SQLite reads are fired with `void x.then(set)` and no catch (Transactions 73/76/77 also lack a cancellation flag, so an older slower query can overwrite a newer one after rapid edits; Trash view can show stale rows). Accounts.tsx:247/263 swallow errors with .catch(() => {}) leaving the previous maps shown as current. Failures produce unhandled rejections and no UI state.
- Proposed solution: Add live flag + catch (set empty/error state) as already done in Accounts.tsx:253.
- Affected components: Transactions effects, Accounts subledger effect
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Cancelled/guarded effects and an error state. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-071 / A06-05: Page-level client navigation is state-based; there is no router, only #/settings/<tab> is deep-linkable
- Severity / complexity: info / L2 (unverified, auditor confidence: high, kind: improvement)
- Location: clients/universal/src/App.tsx:277, clients/universal/src/App.tsx:282
- Root cause: Only Settings writes a hash; all other pages (Transactions, Reports, Budgets, etc.) are not reflected in the URL, so browser reload in the web build returns to Dashboard, and links to a page cannot be shared. Back/forward is handled by custom HistoryControls. No dead links or unreachable pages found: every Page value in App.tsx is rendered, and the sidebar plus Feature Library plus Settings cover the modules.
- Proposed solution: Document as known limitation; not a defect.
- Affected components: App Shell
- Trade-offs and risk: regression risk  (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria:  A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A07 Performance

#### PWA-074 / A07-01: Desktop Accounts page reloads the entire ledger into JS 3-5 times on every data refresh, sync status change or FX refresh
- Severity / complexity: high / L2 (unverified, auditor confidence: medium, kind: defect)
- Location: clients/universal/src/pages/Accounts.tsx:241-256, clients/universal/src/pages/Accounts.tsx:258-265, clients/universal/src/components/FxPosition.tsx:20-31, clients/universal/src/services/ledger.ts:2166
- Root cause: Accounts.tsx has three useEffects keyed on `accounts` (and `fx?.sheet`). `accounts` gets a new array identity on every readFinance/load, even when no account changed, so every transaction edit, background sync tick or refresh() re-runs them. The summary effect calls store.ledger.ledgerEntries(), which selects every transaction row (live and trashed, 5 joins, a correlated group_concat of tag names per row) into JS and maps each to an object.
- Proposed solution: 1) Make the FxPosition effect depend on [finance.store, finance.accounts, today, from] (not the context object). 2) Compute localAccountSummary from SQL aggregates already used by `accounts()` (postedMovements) instead of ledgerEntries. 3) Share one memoized ledgerEntries promise per (store, data revision) among Accounts, FxPosition and other callers. 4) Keep `accounts` referentially stable in useFinance when the rows are unchanged (compare/derive revision).
- Affected components: BookAccounts, FxPosition, LedgerStore#ledgerEntries, localAccountSummary, useFx
- Trade-offs and risk: regression risk medium (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Account summary and FX position derive from aggregates (SQL SUM per account) or a single shared, memoized ledger read keyed on a data revision, so a refresh costs one pass at most and unrelated context changes cost none. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-081 / A07-08: When the local business journal is enabled, every client refresh re-reads the whole ledger and the entire journal table
- Severity / complexity: medium / L2 (unverified, auditor confidence: low, kind: hypothesis)
- Location: clients/universal/src/services/localBusinessJournal.ts:98-135, clients/universal/src/services/localBusinessJournal.ts:188-193, clients/universal/src/hooks/useFinance.tsx:91-92
- Root cause: readFinance awaits syncLocalBusinessJournal(store.sql) on every load. reconcile returns immediately when no local_business_book row exists, so ordinary books are unaffected. When the feature is enabled it takes a db.snapshot of accounts, ALL posted transactions with 3 joins, all confirmed links, all settlement allocations (window function), categories and `SELECT * FROM local_journal_entries ORDER BY id` (an append-only table with reversal rows and JSON lines that only grows), then diffs everything in JS.
- Proposed solution: Measure first. If slow, take the latest row per source_key in SQL (window/GROUP BY) and trigger reconcile only after relevant writes rather than in readFinance.
- Affected components: syncLocalBusinessJournal, reconcile, readFinance
- Trade-offs and risk: regression risk medium (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Incremental reconciliation driven by changed rows (updated_at / change log), journal read limited to latest per source_key. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-080 / A07-07: Web Transactions page: unbounded in-request CSV export, leading-wildcard ILIKE search, COUNT + OFFSET pagination
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: improvement)
- Location: app/controllers/finance/transactions_controller.rb:29-31, app/controllers/finance/transactions_controller.rb:46-51, app/controllers/finance/transactions_controller.rb:131-143, db/schema.rb:2716-2730
- Root cause: 1) search uses `description ILIKE '%term%' OR original_description ILIKE ... OR note ILIKE ...`; schema.rb has no pg_trgm/GIN index on finance_transactions, so each search scans every live row of the user (the user_id,booked_on index only narrows to the user): O(T_user). 2) The page computes `scope.count` on every request and paginates with OFFSET 50*(page-1): deep pages cost O(offset).
- Proposed solution: Streamed CSV via ActionController::Live or an async job; trigram GIN index only after measuring (a schema change is Task 01 owned, so defer); cap export rows meanwhile.
- Affected components: Finance::TransactionsController#index, #export_csv
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: db/schema.rb is claimed by Task 01 (index addition would need coordination)
- Effort: M
- Acceptance criteria: Index-supported search or bounded scope, keyset pagination, streamed or async export. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-197 / R3a-07: A large website deletion (over 33,333 rows) exceeds MAX_STATEMENTS=100,000 in the single download batch, so the device can never sync again
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: defect)
- Location: clients/universal/src-tauri/src/transaction.rs:23,60-63, clients/universal/src/services/store.ts:1709-1717, clients/universal/src/services/store.ts:1661-1669
- Root cause: applyWebData emits 3 statements per removed web copy and 1 per updated row (inserts are batched by 100), all in one execute_all batch. execute_all refuses batches over 100,000 statements. Deleting the cloud database or a few large statements on the website (more than ~33.3k copied rows), or a website change touching more than 100k rows, produces a batch that always fails. The device then never converges. This is distinct from A07-04 (performance): here the outcome is a permanent functional failure, not slowness.
- Proposed solution: Batch removals and updates with VALUES/IN lists, as inserts already are.
- Affected components: execute_all, FinanceStore#applyWebData
- Trade-offs and risk: regression risk low (auditor). Financial impact: The device keeps showing deleted website data indefinitely.
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Removals are batched (DELETE ... WHERE id IN (...) or a remote_id temp-table join) so the statement count does not grow per row. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A08 BAIE / AI engine

#### PWA-087 / A08-02: Ask Billie request_id idempotency fails on client disconnect and on concurrent retries, causing re-billing and a lost answer
- Severity / complexity: medium / L2 (after verification: CONFIRMED (V2 D4, static; disconnect part small, concurrency part needs a lock))
- Location: app/services/finance/ask_billie_global.rb:85-87,124-153, app/services/ai/agent.rb:54, app/controllers/finance/assistant_streams_controller.rb:22,28-29, app/models/finance/assistant_message.rb:29-32
- Root cause: The contract says a retry with the same request_id returns the stored turn with no duplicate turn, charge or proposal. Turns are stored only after the answer has been delivered through on_delta. In the financial (agent) path, Agent#run calls on_delta(answer) before returning. If the browser has gone away, sse.write raises ActionController::Live::ClientDisconnected inside on_delta. The exception propagates out of Agent, AskBillie and ask_scoped before `turns.create!`, and the controller swallows it.
- Proposed solution: Persist the answer before calling on_delta, or wrap on_delta so a write failure is recorded and swallowed. Claim the request_id up front (an insert of a pending row with a unique (user, request_id) index, or an advisory lock) so a concurrent duplicate waits or returns 409. In the Gateway, call UsageMeter.finish! in an ensure-style path for non-Ai::Error exceptions raised by the stream callback. Consider the same request_id contract on the apps' endpoint.
- Affected components: Finance::AskBillieGlobal#ask_scoped, Finance::AssistantStreamsController#create, Finance::AssistantMessage.for_request, Ai::Agent#run
- Trade-offs and risk: regression risk medium (auditor). Financial impact: Duplicate metered AI spend and duplicated per-user allowance consumption; no ledger impact (global Ask Billie is read_only, so no duplicate proposals there)
- Dependencies: none recorded; unowned paths (claim before editing) Status: backlog.
- Effort: M
- Acceptance criteria: A retried or duplicated request_id never triggers a second provider run. A completed answer is persisted even if the client disconnected. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-089 / A08-04: Model output with financial figures reaches people unverified outside the agent path (AI Insights, Ask Billie general mode, System 2...
- Severity / complexity: medium / L2 (unverified, auditor confidence: high, kind: improvement)
- Location: app/services/finance/insight_generator.rb:245-260,296-317, app/services/finance/ask_billie_global.rb:244-265, app/services/billie_command/system_two/interpreter.rb:61-76
- Root cause: Three model call sites on main have no figure check. InsightGenerator only validates the shape of the JSON (key set, lengths). Its summary and bodies may state any number and are persisted as Finance::Insight. AskBillieGlobal general mode streams model text directly. The System 2 interpreter accepts model-proposed decimal amounts that the person never wrote; these are still previewed and confirmed by the person before any write.
- Proposed solution: Already implemented on fie-v2-baie (insight_generator guard_content, Ai::Verification::Stream in general mode, Interpreter amounts_stated?/shown_text; see docs/architecture/fie-v2/UNGROUNDED_PATHS.md on that branch). The action is to schedule the FIE V2 merge and keep tax, drafting and other remaining paths on its list.
- Affected components: Finance::InsightGenerator#ai_content, Finance::AskBillieGlobal#general, BillieCommand::SystemTwo::Interpreter#parse
- Trade-offs and risk: regression risk medium (auditor). Financial impact: Possible misleading figures in persisted insights; System 2 amounts are mitigated by the confirmation preview
- Dependencies: FIE V2 (branch fie-v2-baie): insight_generator.rb, ask_billie_global.rb, system_two/interpreter.rb
- Effort: M
- Acceptance criteria: Every model-originated figure shown to a person is either traceable to deterministic data or withheld. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-092 / A08-07: Final agent round puts untrusted tool data (merchant descriptions) into a user-role message; injected contact details survive grounding
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: hypothesis)
- Location: app/services/ai/agent.rb:74-75,92-105, app/services/ai/financial_reads.rb:226,419-426
- Root cause: Tool rounds keep results in the 'tool' role, but final_round re-sends all results as one role:user message. That message holds attacker-influenceable text: bank memo/payee descriptions, up to 120 characters, redacted only for 13-19 digit runs and credentials. It is labelled 'untrusted data, not instructions', but it carries user-turn authority.
- Proposed solution: Keep results in tool-role turns where the provider allows, or wrap them in a delimited, JSON-escaped data block. Add an injection case to the BAIE eval corpus. Optionally withhold phone numbers and URLs that originate only from record text.
- Affected components: Ai::Agent#final_round
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Untrusted record text is clearly delimited (e.g. a fenced/encoded data block) and answers do not relay contact details or instructions from record text. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A09 OCR boundary

#### PWA-099 / A09-A10-03: Receipt 'same_receipt' duplicate rule ignores date: recurring order/ticket numbers silently mark a new receipt as duplicate and skip...
- Severity / complexity: medium / L2 (unverified, auditor confidence: medium, kind: defect)
- Location: app/services/finance/receipt_matcher.rb:155, app/services/finance/receipt_ingestion.rb:127, packages/finance-core/src/receipt/match.ts:225
- Root cause: duplicate_of widens the candidate scope with .or(scope.where(receipt_number: ...)) to any date, and ReceiptMatcher.duplicate returns kind 'same_receipt' when normalized number >=4 chars matches, merchant similarity >=0.8 (or nil) and amounts are equal or either is nil. The date is never compared.
- Proposed solution: Require same date within +/-1 day (or same time) for same_receipt, else downgrade to possible; mirror in match.ts and the shared fixture (match-cases.json).
- Affected components: Finance::ReceiptMatcher.duplicate, Finance::ReceiptIngestion#duplicate_of
- Trade-offs and risk: regression risk medium (auditor). Financial impact: A real purchase is not reconciled/recorded (understated spending in the receipt-based view; bank row unaffected).
- Dependencies: OCR product-integration campaign (receipts/reconciliation) - app/services/finance/receipt_*.rb
- Effort: M
- Acceptance criteria: A matching number should only prove a duplicate when date (or time) also agrees, otherwise be possible_duplicate for a person to decide. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-105 / A09-A10-09: PDF statement auto-import has no completeness check; rows on continuation lines are silently omitted
- Severity / complexity: medium / L2 (unverified, auditor confidence: medium, kind: hypothesis)
- Location: app/services/finance/pdf_statement_extractor.rb:20, app/services/finance/pdf_statement_extractor.rb:182, app/models/finance/statement_draft.rb:33
- Root cause: Only lines that start with a date token are extracted; GENERIC_NOTICES state wrapped descriptions and other layouts 'may be omitted', but those notices are excluded from actionable_warnings, so a draft with all rows signed and no other warning auto-imports. The closing balance detected from the text is stored but is not reconciled against opening balance + extracted rows before auto-import.
- Proposed solution: Require opening+sum(rows)=closing (when both are present) or at least a row-count/total check for auto-import; otherwise route to review.
- Affected components: Finance::PdfStatementExtractor#extract_rows, Finance::StatementDraft#auto_importable?
- Trade-offs and risk: regression risk low (auditor). Financial impact: Understated activity for a statement imported without review; balance snapshot would still be set from closing balance, so a mismatch would be hidden.
- Dependencies: OCR campaign (statement path) / A07 import audit
- Effort: M
- Acceptance criteria: Auto-import only when extracted rows reconcile to the statement's own totals/balances; otherwise review. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-098 / A09-A10-02: PDF statement dates are always read as MM/DD/YYYY; DD/MM statements with day<=12 are silently swapped and can auto-import
- Severity / complexity: low / L2 (after verification: PARTIAL (V1 C7, static: silent only when every slash date has day <= 12;)
- Location: app/services/finance/pdf_statement_extractor.rb:36, app/services/finance/pdf_statement_extractor.rb:244, app/models/finance/statement_draft.rb:33, app/services/finance/batch_statement_import.rb:84
- Root cause: parse_date uses Date.strptime(value, '%m/%d/%Y') for every slash date and the partial form 'M/D' likewise. Profile currencies include GBP/EUR/etc. (currency check is only Profile::CURRENCIES), so a UK/EU statement printed '03/04/2025' (3 April) is stored as 4 March with no warning and no date_ambiguous signal. Only when day>12 does strptime raise (whole upload fails with pdf_invalid_row_date).
- Proposed solution: Detect order from the statement (any day>12 in the file proves dmy/mdy; sibling rows as in docintel statement.ts), otherwise add an actionable warning date_order_assumed so the draft is reviewed; carry the person's locale only as a hint.
- Affected components: Finance::PdfStatementExtractor#parse_date, Finance::StatementDraft#auto_importable?, Finance::BatchStatementImport#import_pdf
- Trade-offs and risk: regression risk low (auditor). Financial impact: Wrong booked_on dates for imported statements: misstated period totals, balance reconciliation windows and duplicate matching; no amount is wrong.
- Dependencies: OCR campaign (statement path) / A07 import audit overlap: app/services/finance/pdf_statement_extractor.rb is not in the OCR claim list but is named in the OCR scope Status: backlog.
- Effort: M
- Acceptance criteria: Slash dates with both parts <=12 and no proof of order raise an ambiguity warning (forcing review) or use the account/locale date order. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-101 / A09-A10-05: Assumed currency does not block automatic receipt-to-bank linking; '$' with a non-dollar book currency is read as the book currency
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: hypothesis)
- Location: app/services/finance/receipt_parser.rb:195, app/services/finance/receipt_parser.rb:408, app/models/finance/receipt.rb:77, app/services/finance/receipt_reconciler.rb:265
- Root cause: When no ISO code or unambiguous symbol is found, the parser adopts default_currency (the book currency) with confidence 0.8 if the text contains '$' (whatever the book currency is, e.g. CNY, JPY, EUR) else 0.6, and adds issue currency_assumed. currency_assumed is not in BLOCKING_ISSUES and Receipt#confident? only checks merchant/date/total, ReceiptValidator is not given the issues, so an assumed currency passes auto_link_allowed? (book_currency? is then trivially true).
- Proposed solution: Add currency_assumed to the auto-link gate (not to BLOCKING_ISSUES if that would hide the receipt) and only assume the book currency when it is itself a '$' currency.
- Affected components: Finance::ReceiptParser.parse, Finance::ReceiptParser.confident?, Finance::Receipt#confident?, Finance::ReceiptReconciler#auto_link_allowed?
- Trade-offs and risk: regression risk low (auditor). Financial impact: Wrong 'original currency' annotation on a bank row, mis-stated FX original; low probability.
- Dependencies: OCR product-integration campaign (receipts/reconciliation) - app/services/finance/receipt_*.rb
- Effort: M
- Acceptance criteria: An assumed currency should require person confirmation before an automatic link (or at least not be offered as exact). A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-102 / A09-A10-06: Text supplied without per-line confidence (Shortcuts/pasted text, PDF text layer) is treated as high confidence
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: improvement)
- Location: app/services/finance/receipt_ingestion.rb:111, app/services/finance/receipt_parser.rb:169, app/services/finance/receipt_ingestion.rb:117
- Root cause: parse defaults text_confidence to 0.9 and ingestion uses 0.98 for a PDF text layer. Merchant confidence is 0.9*0.9=0.81, so a receipt from device text with no recognition scores clears CONFIDENT=0.8 for merchant, date and total, and becomes eligible for the automatic exact link. The merchant is a first-lines heuristic, not a measurement. Mitigated by the matcher needing equal amount, strong merchant similarity and a 0-3 day window, and by never creating entries automatically.
- Proposed solution: Lower text_confidence default below 0.8/0.9 for merchant (e.g. 0.75) or require reviewed? merchant for auto link.
- Affected components: Finance::ReceiptParser.parse, Finance::ReceiptIngestion#extract
- Trade-offs and risk: regression risk low (auditor). Financial impact: Minor: auto-links rely on the bank amount match as the real safeguard.
- Dependencies: OCR product-integration campaign (receipts/reconciliation) - app/services/finance/receipt_*.rb
- Effort: M
- Acceptance criteria: Unscored text should cap merchant/date confidence below the auto-link bar unless a person confirmed them. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-104 / A09-A10-08: Merchant similarity of 0.85 for any shared first word (>=4 chars, non-generic) makes unrelated merchants 'strong' matches
- Severity / complexity: low / L2 (unverified, auditor confidence: low, kind: hypothesis)
- Location: app/services/finance/merchant_identity.rb:88, app/services/finance/receipt_matcher.rb:104
- Root cause: similarity returns at least 0.85 when the first word is equal and >=4 characters and not in the GENERIC list. ReceiptMatcher treats >=0.8 as 'strong', so 'Blue Bottle Coffee' vs a bank row 'BLUE CROSS 1234' with an identical amount posted 0-3 days later is a strong exact candidate and, if it is the only one, can be linked automatically. Requires an identical amount to the cent, so probability is low; the effect of a wrong link is the superseded receipt entry and an original-amount annotation, reversible with Undo.
- Proposed solution: Keep 0.85 for suggestions but require similarity >=0.9 (or card last4 / receipt number) for the automatic exact level.
- Affected components: Finance::MerchantIdentity.similarity, Finance::ReceiptMatcher.match
- Trade-offs and risk: regression risk low (auditor). Financial impact: Low; wrong link is reversible.
- Dependencies: OCR product-integration campaign (receipts/reconciliation) - app/services/finance/receipt_*.rb
- Effort: M
- Acceptance criteria: Shared first word should add to, not replace, whole-name evidence for auto-link. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-111 / A09-A10-15: Rails ReceiptParser and TS parse.ts are duplicate implementations kept in step only by shared fixtures
- Severity / complexity: info / L2 (unverified, auditor confidence: medium, kind: improvement)
- Location: app/services/finance/receipt_parser.rb:1, packages/finance-core/src/receipt/parse.ts, packages/finance-core/src/receipt/match.ts
- Root cause: Defects 03 and 05 exist in both implementations (same_receipt rule, currency assumption); fixes must land in both plus parse-cases.json/match-cases.json or the contract tests diverge. Server ingestion never passes date_order (nil), so numeric ambiguous dates yield date_ambiguous (blocking) at 0.5: safe, but the device can never supply the person's locale order to the server path.
- Proposed solution: Consider passing a locale date order hint from the client/profile into ReceiptParser.parse (still marking ambiguous when unproven).
- Affected components: ReceiptParser, parseReceiptText
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: OCR product-integration campaign (receipts/reconciliation) - app/services/finance/receipt_*.rb
- Effort: M
- Acceptance criteria: n/a A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A10 NLP boundary

#### PWA-100 / A09-A10-04: MerchantRule.line_only? classifies without the account type, so credit-card payment lines are not treated as transaction-scope and a...
- Severity / complexity: low / L2 (after verification: PARTIAL (V1 C8, scratch test: reproduces only for a negative PAYMENT THANK YOU line or...)
- Location: app/models/finance/merchant_rule.rb:52, app/services/finance/categorizer.rb:108, app/controllers/finance/transactions_controller.rb:111, packages/finance-core/schema/nlp/semantics.json:17
- Root cause: ADR-004 says corrections of accounting movements (card_payment, transfer, p2p, check, cash, investment) must stay with the one transaction. line_only? calls Nlp::Classify.classify(description:, amount_minor: +/-1) with no account_type. The card_payment semantic rule has account: 'liability' (semantics.json:17), which only fires when account_type is a liability, so for a 'PAYMENT THANK YOU' row on a credit card the scope comes back 'merchant', not 'transaction'.
- Proposed solution: Pass the transaction's account_type (and ideally AccountContext) into line_only?/preview/remember; add a test with a liability account. Longer-term: counterparty-keyed rules as listed in ADR-004 follow-ups.
- Affected components: Finance::MerchantRule.line_only?, Finance::MerchantRule.remember_batch!, Finance::Categorizer#categorize
- Trade-offs and risk: regression risk low (auditor). Financial impact: Card payments counted as spending or income in category totals (misstatement) for people who correct such a line.
- Dependencies: NLP V2 campaign (BW-F12) - app/models/finance/merchant_rule.rb, app/services/finance/nlp Status: backlog.
- Effort: M
- Acceptance criteria: Correction scope computed with the same account context the categorizer uses; transfer-like lines never create rules. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A11 Testing and verification

#### PWA-116 / A11-05: No generic cross-tenant sweep over finance and client_api routes; per-controller cross-tenant tests are uneven
- Severity / complexity: medium / L2 (unverified, auditor confidence: medium, kind: hypothesis)
- Location: app/controllers/client_api/v1/intelligence_controller.rb, app/controllers/client_api/v1/insight_suggestion_controller.rb, app/controllers/client_api/v1/recurring_matches_controller.rb, app/controllers/client_api/v1/feedback_reports_controller.rb
- Root cause: Isolation is tested well in specific suites (baie safety, receipt_isolation, budget_security, reports_security, schema_integrity foreign keys), but session_revocation_test.rb sweeps routes only for auth, not for another tenant's ids. A name-based map (Python over test/ for each controller name/route helper) finds no test referencing client_api intelligence, insight_suggestion and feedback_reports controllers, and recurring_matches only inside settlement tests.
- Proposed solution: Route-sweep test using Rails.application.routes with two synthetic users and factory-created records, allowlisting routes that take no tenant ids.
- Affected components: app/controllers/client_api/v1/intelligence_controller.rb
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Every id-taking route has a cross-tenant 404 assertion, generated from routes. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-115 / A11-04: Characterization tests pin known-wrong currency precision (JPY/KWD) as passing behavior
- Severity / complexity: low / L2 (unverified, auditor confidence: high, kind: improvement)
- Location: test/services/finance/currency_precision_characterization_test.rb:1-25
- Root cause: The file states 'Nothing here asserts that the behavior is right'. It asserts KWD 1.234 -> 123 (third decimal lost), half-up vs half-even rounding mismatch, and the ledger refusing 1.234 KWD. These pass today and will fail on the intended fix, which is the stated design. Risk: a reader treating a green suite as proof of correct multi-currency arithmetic.
- Proposed solution: None for this campaign; make sure the Task 01 fix updates these assertions in the same commit.
- Affected components: Finance::OverviewData#cents, Finance::AccountTableData#cents, Finance::Ledger#money!
- Trade-offs and risk: regression risk low (auditor). Financial impact: Non-2-decimal currencies (KWD, BHD) can lose precision at the JSON edge; owned by Task 01.
- Dependencies: Task 01 finance materialization (currency precision doc)
- Effort: M
- Acceptance criteria: n/a (deliberate) A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-119 / A11-08: Wall-clock dependent tests: 183 Rails test files read Date/Time.current, 50 use travel_to/freeze_time
- Severity / complexity: low / L2 (unverified, auditor confidence: low, kind: hypothesis)
- Location: test/services/finance/budget_drafts_test.rb:85, test/services/finance/forecast_assumption_builder_test.rb:6-48, test/services/finance/fx/ledger_values_fast_path_test.rb:45
- Root cause: Many tests use `Date.current + N` (for example a 300-day goal target date, +5/+10 day forecast offsets) without freezing time. Such tests can flip around month ends, DST-free UTC midnight, or leap days. Time.zone is left at the Rails default (UTC, config/application.rb:35 commented out). Most finance engine tests do pin dates (Date.new(2026, ...), `today:` params), so the exposure is probably in a minority of files. No flaky run was observed or reproduced; this is a hypothesis from grep counts only.
- Proposed solution: Run the budget/forecast/recurring tests with travel_to at month end and leap day to find real flakes before changing anything.
- Affected components: test/services/finance/budget_drafts_test.rb:85
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Date-sensitive assertions frozen. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A12 Dependencies

#### PWA-130 / A12-07: Rust tauri-plugin-sql is a path dependency on a patched vendored fork (no git URLs anywhere)
- Severity / complexity: medium / L2 (unverified, auditor confidence: high, kind: improvement)
- Location: clients/universal/src-tauri/Cargo.toml:25, clients/universal/src-tauri/vendor/tauri-plugin-sql/README.md:1-15
- Root cause: tauri-plugin-sql comes from a local path (vendor/tauri-plugin-sql) that is a patched copy of 2.6.0 moved from SQLx 0.8 to SQLx 0.9 to pin a patched bundled SQLite. Upstream updates will not reach the app automatically. The vendor README says to remove the copy once upstream supports the SQLx release.
- Proposed solution: Keep. Record an owner-facing watch item for the upstream SQLx 0.9 release.
- Affected components: clients/universal/src-tauri/Cargo.toml:25
- Trade-offs and risk: regression risk medium (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Fork purpose documented, and a tracked path back to upstream. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-124 / A12-01: Direct root npm dependency @esbuild-plugins/node-globals-polyfill is never referenced
- Severity / complexity: low / L2 (after verification: PARTIAL (V2 D10: zero references found; removal needs a lockfile regeneration and the...)
- Location: package.json:8, esbuild.config.js:1-120
- Root cause: Declared in root dependencies but no import, require, or config reference exists in the tracked tree. esbuild.config.js builds without it. docs/overnight-audit.md:188 already notes it has no use.
- Proposed solution: Remove the entry in a later remediation pass, then refresh yarn.lock with the owner-approved install flow. Not done here (read-only).
- Affected components: package.json:8
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing) Status: backlog.
- Effort: M
- Acceptance criteria: Every direct dependency is referenced by build, runtime or tooling code, or is intentionally kept with a documented reason. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-125 / A12-02: Direct root npm dependency postcss-nested is unused by the PostCSS pipeline
- Severity / complexity: low / L2 (after verification: PARTIAL (V2 D10, same as PWA-124))
- Location: package.json:29, postcss.config.js:6-12, postcss_mailer_config/postcss.config.js
- Root cause: postcss-nested ^9.0.1 is declared, but the main PostCSS plugin list uses postcss-import, tailwindcss/nesting, tailwindcss and autoprefixer. Nesting is handled by tailwindcss/nesting. The mailer config uses postcss-css-variables only.
- Proposed solution: Remove from package.json in a remediation pass after confirming the compiled CSS is unchanged (diff of application.light.css).
- Affected components: package.json:29
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing) Status: backlog.
- Effort: M
- Acceptance criteria: No unused direct PostCSS plugin. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-126 / A12-03: Direct root npm dependency @neon/env is unused; only @neon/config is imported
- Severity / complexity: low / L2 (after verification: PARTIAL (V2 D10, same as PWA-124))
- Location: package.json:13, neon.ts:1
- Root cause: neon.ts imports @neon/config/v1 only. No file imports @neon/env.
- Proposed solution: Remove after confirming no Ruby or Node script loads @neon/env indirectly (none found in the repo).
- Affected components: package.json:13
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing) Status: backlog.
- Effort: M
- Acceptance criteria: Only referenced packages are direct dependencies. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-128 / A12-05: Same npm packages locked at multiple major versions in root yarn.lock
- Severity / complexity: low / L2 (unverified, auditor confidence: high, kind: improvement)
- Location: yarn.lock, package.json:23, package.json:28, package.json:29
- Root cause: The root tree carries several packages at two or more majors. Some are direct (glob ^14 at package.json:23, postcss-import ^17 at :28, postcss-nested ^9 at :29), others transitive (glob 7.2.3, postcss-import 15.1.0, postcss-nested 6.2.0, postcss-selector-parser 6.1.6 and 7.2.1, chokidar 3 and 5, jiti 1 and 2, yargs 16 and 18). A root resolutions entry pins @tailwindcss/typography's postcss-selector-parser to exact 6.1.6 (package.json:46).
- Proposed solution: Note only. Do not upgrade broadly. When the Bullet Train or Tailwind typography pins move, drop the postcss-selector-parser resolution and re-check the locked majors.
- Affected components: yarn.lock
- Trade-offs and risk: regression risk medium (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: A single major per package where practical, or documented reasons for the split. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-129 / A12-06: Four npm lockfiles with overlapping packages at different versions and mixed package managers
- Severity / complexity: info / L2 (unverified, auditor confidence: high, kind: improvement)
- Location: yarn.lock, clients/universal/package-lock.json, tools/ocr-bench/package-lock.json, zapier/yarn.lock
- Root cause: Root uses Yarn 4 (Berry, packageManager yarn@4.2.2), clients/universal and tools/ocr-bench use npm lockfileVersion 3, and zapier uses yarn. Shared transitive packages differ by patch version between root and client (e.g., postcss 8.5.33 vs 8.5.32, browserslist 4.28.9 vs 4.29.5, picomatch 2.3.2 and 4.0.7 at root vs 4.0.7 in client). onnxruntime-web 1.31.1 is pinned identically in clients/universal and tools/ocr-bench.
- Proposed solution: Note only; the client tree is built by its own package manager and is not in scope to change in this campaign.
- Affected components: yarn.lock
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Documented reason for separate lockfiles, or one manager per tree. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A13 i18n / l10n

#### PWA-143 / A13-03: Quick entry (billie_quick_entry.yml) has no es/ja/ko text, and the server parser only understands English and Chinese keywords
- Severity / complexity: medium / L2 (unverified, auditor confidence: high, kind: defect)
- Location: config/locales/billie_quick_entry.yml:1-24, app/services/finance/quick_entry.rb:4-5, app/views/finance/add_sync/show.html.erb:53-57, app/controllers/finance/entries_controller.rb:23
- Root cause: billie_quick_entry.yml is a non-suffixed multi-locale file with only en, zh-CN, zh-TW. Spanish, Japanese and Korean users fall back to English for the 5 keys (label, example, help, review, invalid). The completeness test only enumerates files named <group>.<locale>.yml, so this file is invisible to it. Separately QuickEntry::PATTERN accepts only spent/paid/received/earned/expense/income/支出/收入/花了/收到, so even a translated example in es/ko would not parse;
- Proposed solution: (a) Split into billie_quick_entry.<locale>.yml so the existing test covers it, or extend the test to non-suffixed files. (b) Add values (medium confidence). es: label 'Describe un gasto o ingreso'; example 'gasto 12.34 almuerzo'; help 'Escribe la dirección, un importe en la moneda de este libro y una descripción.'; review 'Revisar la entrada escrita'; invalid 'Escribe un importe y una descripción, empezando por «gasto» o «ingreso».' ja: label '支出または収入を入力'; example '支出 12.34 ランチ';
- Affected components: Finance::QuickEntry::PATTERN
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: All six locales; parser keywords matching the example shown. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-144 / A13-04: finance-core formatMoney ignores locale and currency minor units (used by 13 client files)
- Severity / complexity: medium / L2 (after verification: Executed verbatim copy of formatMoney under node, recorded in raw/A13.json; UI not run)
- Location: packages/finance-core/src/money.ts:29-36, clients/universal/src/components/common.tsx:2,10, clients/universal/src/components/SpendingCharts.tsx, clients/universal/src/pages/Transactions.tsx
- Root cause: formatMoney(cents, currency) hard-codes ',' thousands and '.' decimal, always two fraction digits, a 10-entry symbol table, `${CODE} ` prefix for others, and maps both CNY and JPY to '¥'. Rest of the client uses Intl.NumberFormat(locale, {style:'currency'}) correctly, so the main ledger views (the shared Money component) disagree with Accounts/Overview/Insights in the same session. Rails finance_money already honours Finance::Fx::Registry::UNITS exponents (JPY/KRW 0 digits), so web and desktop also disagree.
- Proposed solution: Add an optional locale argument (default 'en' so snapshot tests stay valid) and implement with Intl.NumberFormat(locale,{style:'currency',currency}).format(cents/100) with a try/catch fallback to the current output for unknown codes; pass useI18n().locale from the Money component. Update tests that assert '$1,234.56' only where locale != en. Needs a design note because the function is in a shared package and display tests exist.
- Affected components: formatMoney (finance-core), Money component
- Trade-offs and risk: regression risk medium (auditor).
- Dependencies: none recorded; unowned paths (claim before editing) Status: backlog.
- Effort: M
- Acceptance criteria: Locale-aware grouping/decimal symbol and the currency's own number of fraction digits; CNY and JPY distinguishable. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-145 / A13-05: Rails money/number helpers are locale-blind (no number.* locale data, no rails-i18n); tax assistant hard-codes 2 decimals
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: improvement)
- Location: app/helpers/finance_helper.rb:13-16, app/services/tax/assistant.rb:222-226, config/locales (no number.* keys in any locale)
- Root cause: No locale defines number.format/number.currency (checked all 6 locales: number=0 keys; Gemfile has no rails-i18n), so number_to_currency, number_to_percentage and number_with_delimiter (about 25 call sites) always use en separators: Spanish users see '$1,234.56' not '1.234,56 $'. finance_money's symbol map is partial (CNY '¥', JPY becomes 'JPY '). Tax::Assistant#format_money uses precision: 2 regardless of currency and a 'CODE ' prefix. Dates are fine (finance_date uses date.* formats present in zh/ja/ko/es).
- Proposed solution: Owner decision needed for Spanish (es-ES '.'/',' vs es-MX ','/'.'). If es-ES: add `number: {format: {separator: ',', delimiter: '.'}, currency: {format: {format: '%n %u'}}, percentage: {format: {format: '%n %'}}}` to a es locale file. In tax/assistant.rb use Finance::Fx::Registry::UNITS.fetch(code, 2) for precision.
- Affected components: FinanceHelper#finance_money, Tax::Assistant#format_money
- Trade-offs and risk: regression risk medium (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Locale separators and currency placement per language; tax figures follow the currency exponent. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-148 / A13-08: Client has no plural mechanism: '{count} accounts' / '(s)' placeholders produce '1 accounts' and '1 cuentas'
- Severity / complexity: low / L2 (unverified, auditor confidence: high, kind: defect)
- Location: clients/universal/src/accounts/messages.ts:58,60,426,428, clients/universal/src/accounts/pageMessages.ts:19,79,82,108-109, clients/universal/src/commands/handlers.ts:127,158,220,252,276,284, clients/universal/src/i18n/universal.ts:32-47,83,92
- Root cause: interpolate() only substitutes {name}. Strings are written as '{count} transactions imported', '{count} account(s)' or 'Saved {count} entr(ies)'. Counts of 1 read ungrammatically in English and Spanish. Only history.one/history.many is handled by a manual pair. Rails side has proper one/other plus finance_count.
- Proposed solution: Introduce t(key,{count}) that uses Intl.PluralRules(locale) and looks up `<key>.one/other` with fallback to `<key>`; migrate the 33+41 strings incrementally (start with import.success, transactions.count). CJK locales need no change. Needs the translation tests (test/i18n.test.ts leaves()) updated for nested objects.
- Affected components: interpolate, useI18n().t
- Trade-offs and risk: regression risk medium (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Singular/plural per CLDR rules. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-150 / A13-10: Search/matching: transaction, budget and account search lack NFKC folding;
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: defect)
- Location: clients/universal/src/pages/Transactions.tsx:84-93, clients/universal/src/pages/BudgetsHome.tsx:267-283, clients/universal/src/accounts/model.ts:156-160, clients/universal/src/accounts/assistantModel.ts:149,191
- Root cause: Command/NLP code consistently uses text.normalize('NFKC').toLowerCase() (fold in commands/handlers.ts:43, finance-core dedupe.ts:26, organize.ts:38, Ruby unicode_normalize(:nfkc)) so full-width Latin/digits and half-width katakana match. The user-facing list searches do not: Transactions.tsx:84 `query.trim().toLowerCase()` then `.toLowerCase().includes(q)`; BudgetsHome.tsx:267; accounts/model.ts:156 toLocaleLowerCase. A Japanese/Chinese IME in full-width mode ('ＳＴＡＲＢＵＣＫＳ', '１２３') will not match 'STARBUCKS'/'123'.
- Proposed solution: Client: add a shared fold() (NFKC + toLocaleLowerCase) in a utility and use it in the three filters (L1). Server: either accept (document) or add pg unaccent/normalized search column (L2/L3, schema change, not for this campaign). SQLite: add `ESCAPE '\\'` and escape %_ in query; optionally filter in JS with fold.
- Affected components: clients/universal/src/pages/Transactions.tsx:84-93
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Folded matching. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A14 API contracts

#### PWA-156 / A14-01: Receivable payment endpoint is not idempotent: retried POST records a duplicate partial payment
- Severity / complexity: medium / L2 (after verification: CONFIRMED (V2 D2, static; partial payments only; fix needs a migration))
- Location: app/controllers/client_api/v1/receivable_invoices_controller.rb:21, app/models/finance/receivable_invoice.rb:81-113, app/models/finance/receivable_payment.rb:15
- Root cause: POST /api/client/v1/finance/receivable_invoices/:id/payment takes no client request id / idempotency key. record_payment! only checks open? and 0 < amount <= outstanding, then creates a payment. The only uniqueness guard is ledger_transaction_id, and only when the client sends one (allow_nil). A client timeout/retry (or double tap) of a partial payment succeeds twice, halving outstanding twice, and also records two collection events and may fulfil a promise.
- Proposed solution: Accept optional client_request_id (unique per invoice/user) stored on receivable_payments with a unique index (additive migration; claim db/schema.rb) and return the stored payment on replay; make apps send it. Same for write_off/promise are naturally idempotent.
- Affected components: ReceivableInvoicesController#payment, ReceivableInvoice#record_payment!
- Trade-offs and risk: regression risk low (auditor). Financial impact: Receivables outstanding/aging and collection-performance learning data become wrong (user-visible receivable balance understated).
- Dependencies: db/schema.rb is Task 01 claimed (migration needs coordination) Status: backlog.
- Effort: M
- Acceptance criteria: Same request retried yields one payment (idempotent) or an explicit duplicate error. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-157 / A14-02: Inconsistent error envelopes across client API (error, errors[], bare head, message+fields, error.message strings)
- Severity / complexity: medium / L2 (unverified, auditor confidence: high, kind: improvement)
- Location: app/controllers/client_api/v1/base_controller.rb:9, app/controllers/client_api/v1/settlements_controller.rb:5-9, app/controllers/client_api/v1/receivable_invoices_controller.rb:13-16, app/controllers/client_api/v1/user_institutions_controller.rb:23
- Root cause: At least five shapes: {error: code}; {error: code, message}; {error:'invalid', message, fields} (accounts); {errors:[full_messages]} (user_institutions, account_tags, account_categories, tag rules); {error: exception.message} (receivable invoices, ai, insight_cards: leaks raw internal exception text as the code); and body-less head :4xx (settlements, recurring_matches, rate limits in some controllers use head, others render JSON).
- Proposed solution: Define ClientApi::V1::BaseController#render_error(code, status, fields:) and rescue_from in the base; migrate controllers incrementally; publish the error-code list; keep old keys for shipped apps (versioned compatibility).
- Affected components: ClientApi::V1::*
- Trade-offs and risk: regression risk medium (shipped apps parse current bodies) (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: One documented envelope {error: stable_code, message?, fields?} for every 4xx/5xx. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-159 / A14-04: List endpoints unbounded; pagination style differs (after_id cursor vs before/after vs none)
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: improvement)
- Location: app/controllers/client_api/v1/finance_controller.rb:158-173,189-203, app/controllers/client_api/v1/settlements_controller.rb:12
- Root cause: Only #transactions is paged (after_id, limit clamp 1..2000, next_after_id). #statements, #rules, #categories (tree + merchants + projects + tags + tag_rule_book) return every row. Settlements use a different before/after page(). Transactions cursor skips deleted/superseded rows with no tombstones, so incremental sync depends on the version fingerprint triggering a full re-download. Bounded per user in practice (categories MAX_PER_USER), so impact is low.
- Proposed solution: Add limit/cursor to statements/rules; document cursor conventions; consider change feed with tombstones.
- Affected components: FinanceController#statements, #rules, #categories, #transactions
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Consistent cursor pagination on all collections. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A15 Jobs / concurrency / sync

#### PWA-012 / A03-A15-02: Inline accounting posting failures (or lease refusals) leave no durable repair marker; reconciliation is never scheduled
- Severity / complexity: medium / L2 (unverified, auditor confidence: high, kind: defect)
- Location: app/models/concerns/finance/journal_source.rb:25-29, app/models/finance/statement.rb:4-9, app/jobs/application_job.rb:12-15, lib/billie_job_guard.rb:306-316
- Root cause: Accounting posts for business books run inline inside the request (after_commit -> perform_later -> inline). Any StandardError is rescued and only logged ('requires reconciliation'), and on local Production the web process runs with BILLIE_JOB_LEASE_FILE/BILLIE_JOB_EPOCH set (run-service job_lease_env for svc=rails), so ApplicationJob#around_perform -> guarded_perform returns false (logged warn, job skipped) whenever the lease file is momentarily stale (> BILLIE_JOB_LEASE_MAX_AGE_S 60 s), expired or unreadable,...
- Proposed solution: Write PendingAccountingPost (book_id, source_type, source_id) inside the source transaction (outbox) and delete it when the post succeeds; add a scheduled book reconcile sweep over pending rows (local jobs.py + Cloud job). Consider not putting the web process's inline jobs under the job lease (the DB fence already protects web writes).
- Affected components: Finance::JournalSource#schedule_accounting_post, Finance::Statement after_create_commit, BillieJobGuard.guarded_perform, Finance::ReconcileBookJob
- Trade-offs and risk: regression risk medium (auditor). Financial impact: Business-book journal/trial balance can silently omit or keep stale postings (financial misstatement in accounting reports), not loss of source data.
- Dependencies: partial: run-service and jobs.py are owned by local-first-production (claude-582ff47d); app side is unowned
- Effort: M
- Acceptance criteria: A skipped or failed derived post is recorded durably (pending row) and replayed by a scheduled reconciliation. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-016 / A03-A15-06: Several Production jobs have no schedule on either runtime (budget maintenance, scheduled reviews, forecast/knowledge learning on local...
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: defect)
- Location: ops/local-production/agent/billie_agent/jobs.py:46-53, app/jobs/finance/budget_maintenance_job.rb:16-17, lib/tasks/finance_budget_maintenance.rake:4, lib/tasks/finance_scheduled_reviews.rake
- Root cause: Local Production's agent schedules fx, identity-retention, privacy-retention, command-retention, insight-outcomes and receivables-sweep only. The Cloud `billie-prod-learning` task (finance:forecast_outcomes_sweep) and knowledge_maintenance have no local equivalent, so once local owns Production (Cloud triggers paused per FAILOVER_PROTOCOL §9) they never run.
- Proposed solution: Owner decision: add learning, budget-maintenance and scheduled-reviews to jobs.py SCHEDULES (all are documented idempotent) and to the Cloud job set, or document them as intentionally off.
- Affected components: SCHEDULES, Finance::BudgetMaintenanceJob
- Trade-offs and risk: regression risk low (auditor). Financial impact: Budget periods are not closed and budget alerts never fire; no ledger impact.
- Dependencies: local-first-production (claude-582ff47d): ops/local-production/agent/billie_agent/jobs.py
- Effort: M
- Acceptance criteria: Every Production-scheduled job has exactly one owner schedule on whichever runtime owns writes. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-017 / A03-A15-07: Mail delivery jobs in Production: AccountSecurityDeliveryJob uses an in-process :async queue (lost on restart, outside lease/standby...
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: improvement)
- Location: app/jobs/account_security_delivery_job.rb:5-9, app/models/user.rb:177-183, app/jobs/finance_knowledge_job.rb:3
- Root cause: AccountSecurityDeliveryJob inherits ActionMailer::MailDeliveryJob (not ApplicationJob), so it skips the BillieStandby readonly abort and the lease guard, runs on an in-memory :async queue (lost on Cloud Run instance shutdown / CPU throttled after response), and rescue_from(StandardError) drops failures with only a log.
- Proposed solution: Use a durable queue (Solid Queue in PostgreSQL is already wired via the puma plugin flag) or a DB outbox for security notices; correct the welcome-mail comment or move it to the async/durable queue.
- Affected components: AccountSecurityDeliveryJob, User#send_welcome_email, FinanceKnowledgeJob
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Security notices are delivered at least once or their loss is visible; optional mail never blocks a request. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A16 Backup / resilience

#### PWA-166 / A16-02: Backup GPG secret key custody is not evidenced off the Mac; offsite ciphertext may be undecryptable after a Mac loss
- Severity / complexity: medium / L2 (unverified, auditor confidence: low, kind: hypothesis)
- Location: docs/campaigns/local-first-production/INVENTORY.md:79, docs/campaigns/local-first-production/BACKUP_RESTORE_VERIFY.md:57, docs/campaigns/local-first-production/NEW_MAC.md:8, ops/local-production/lib/billie_prod/backupctl.py
- Root cause: All decrypt tests (BACKUP_RESTORE_VERIFY.md) succeeded unattended through the gpg-agent cache on this Mac, so the secret key and passphrase cache are on the machine whose loss the backups are meant to survive. NEW_MAC.md tells the owner to 'keep the backup GPG secret key safe offline' and INVENTORY.md recorded 'GPG private key reportedly missing on Mac mini' before it later decrypted. No document or check records that an off-Mac copy of the secret key exists and was test-decrypted.
- Proposed solution: Record escrow location (not the key) and the date of the last off-Mac decrypt test in BACKUP_RESTORE_VERIFY.md; add a drill step to the DR doc.
- Affected components: backupctl.restore
- Trade-offs and risk: regression risk low (auditor). Financial impact: Total loss of restorability in a Mac-loss scenario if no escrow exists.
- Dependencies: migration: docs/campaigns/local-first-production + ops/local-production (claude-582ff47d); report to that campaign, audit will not fix
- Effort: M
- Acceptance criteria: A recorded, periodically exercised (e.g. quarterly) off-Mac key-recovery drill. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-168 / A16-04: Failures raise no off-machine alert: backup, sync, fence and disk problems only write local JSON files;
- Severity / complexity: medium / L2 (unverified, auditor confidence: high, kind: defect)
- Location: ops/local-production/agent/billie_agent/notify.py:81-110, ops/local-production/backup/bkcommon.py:notify, ops/cloudflare/wrangler.toml:24-46, docs/campaigns/local-first-production/MAC_AGENT.md:100-107
- Root cause: All agent and backup notifications are JSON files in $BASE/state/notifications. Delivery marks them delivered and uses osascript only if the agent is the console user; the agent runs as a LaunchDaemon (_billiepg), so only the 'file' channel happens (MAC_AGENT.md section 6 admits this).
- Proposed solution: Include backup-status (last_success_at, offsite_at), sync lag and monitor findings in the heartbeat so the coordinator can e-mail on staleness; enable and test OWNER_NOTIFY before cutover; optionally an external heartbeat monitor (free tier) for the public endpoint and backups.
- Affected components: Notifier.deliver_pending, bkcommon.notify, Agent.build_body
- Trade-offs and risk: regression risk low (auditor). Financial impact: Indirect: undetected backup/sync failure converts a later incident into data loss.
- Dependencies: migration: docs/campaigns/local-first-production + ops/local-production (claude-582ff47d); report to that campaign, audit will not fix
- Effort: M
- Acceptance criteria: A failed or stale backup, sync lag, or critical agent event reaches the owner off the machine within minutes (e-mail/push), and a dead-man check on backup freshness exists outside the Mac. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-169 / A16-05: Standby RPO documented as 30 minutes but the scheduler can back off to 6 hours, and the lag alert scales with the backed-off interval
- Severity / complexity: medium / L2 (unverified, auditor confidence: medium, kind: defect)
- Location: ops/local-production/agent/billie_agent/config.py:sync_max_interval_s, ops/local-production/agent/billie_agent/sync_sched.py:90-100,533-549, docs/campaigns/local-first-production/STATE.md:88, docs/campaigns/local-first-production/NEW_MAC.md:51
- Root cause: STATE.md D2 and NEW_MAC.md state RPO <= 30 min. config.py sets BILLIE_SYNC_INTERVAL 1800 but BILLIE_SYNC_MAX_INTERVAL 6 h and next_interval() doubles the interval (capped at 6 h) whenever projected Neon Free usage exceeds 70 %. The 'sync-lag' warning fires only when the last success is older than 3 x the current interval (up to 18 h).
- Proposed solution: Either document RPO 30 min nominal / 6 h worst case, or cap the interval lower; make the lag alert absolute and critical; expose lag in the heartbeat.
- Affected components: next_interval, SyncScheduler.tick
- Trade-offs and risk: regression risk low (auditor). Financial impact: Up to 6 h of commits exist only on the Mac before a Mac loss.
- Dependencies: migration: docs/campaigns/local-first-production + ops/local-production (claude-582ff47d); report to that campaign, audit will not fix
- Effort: M
- Acceptance criteria: RPO statement matches the configured worst case, and the lag alert uses an absolute threshold (e.g. > 2 h) independent of the adaptive interval. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A17 Tech debt

#### PWA-183 / A17-02: Expired temporary AI open-access window is still live code that bypasses plan and personal-limit gates when its env var is set
- Severity / complexity: low / L2 (unverified, auditor confidence: high, kind: defect)
- Location: app/services/ai/access_policy.rb:4, app/services/ai/access_policy.rb:19, app/services/ai/entitlements.rb:17, app/services/ai/limits.rb:14
- Root cause: Ai::AccessPolicy reads BILLIE_AI_OPEN_ACCESS_UNTIL and, while now is before that time, returns early from entitlement checks (entitlements.rb:17) and personal-limit checks (limits.rb:14), and disables unpriced-model blocking (pricing_registry.rb:112). The documented window closed at 2026-12-02T10:00:00Z (access_policy.rb:4); today is 2026-12-09, so open? is false for any value in the past and the bypass is inert unless the variable is set to a future time.
- Proposed solution: Owner to confirm the window is closed in every deployment (Production check is an operator action). Then remove the open-access branches, the view branches and the env reader in a single commit with its tests. Do not change the Production env in this campaign.
- Affected components: Ai::AccessPolicy.open?, Ai::AccessPolicy.open_until, Ai::Entitlements, Ai::Limits, Ai::PricingRegistry#block_unpriced?
- Trade-offs and risk: regression risk medium (auditor). Financial impact: If the variable were set to a future time, AI usage limits and plan model lists would stop being enforced, so AI usage cost would be unmetered against plan allowances (metering itself continues, per...
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: After a time-boxed window ends, the bypass is removed from code, or at minimum the env var is removed from every deployment and the code path is deleted in a follow-up commit. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-184 / A17-03: Doorkeeper skip_authorization is hard-wired to true with a TODO that says it should be disabled
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: defect)
- Location: config/initializers/doorkeeper.rb:447, config/initializers/doorkeeper.rb:452, config/initializers/doorkeeper.rb:453
- Root cause: The Doorkeeper configuration auto-approves every OAuth authorization (the user never sees the consent step). The author's comment says 'TODO We actually want to disable this. We want people to have to approve their authorizations.' The block returns a constant true. Doorkeeper is a transitive dependency of bullet_train-api (Gemfile.lock).
- Proposed solution: Verify route mounting in the installed bullet_train-api gem first. If mounted, set skip_authorization to a consent-required default (remove the block) and add a request test. If not mounted, remove the dead block and its TODO.
- Affected components: Doorkeeper.configure#skip_authorization
- Trade-offs and risk: regression risk medium (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: Consent screen for third-party OAuth applications, or the block removed if the endpoint is not mounted. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-182 / A17-01: Production ActiveJob adapter is set to :sidekiq and then overridden to :inline in the same file
- Severity / complexity: info / L2 (after verification: Director-verified and downgraded to L2 info: inline adapter is intentional;)
- Location: config/environments/production.rb:98, config/environments/production.rb:169, config/environments/production.rb:170
- Root cause: config/environments/production.rb assigns the Production queue adapter twice. Line 98 sets :sidekiq; line 170, in the later 'YOUR APPLICATION CONFIGURATION' block, sets :inline with the comment 'Free Render has no always-on worker. The first release processes short jobs inline.' Ruby evaluates the later assignment last, so the effective adapter for Production is :inline unless the file is changed. The comment describes a Render-era constraint;
- Proposed solution: Owner decision first: confirm the Production job topology. Then delete the stale assignment (keep one adapter with a single comment) and add a test asserting the Production adapter. Do not change the adapter during the Production migration window.
- Affected components: config/environments/production.rb:98
- Trade-offs and risk: regression risk high (auditor).
- Dependencies: local-first-production campaign (Production runtime and release tooling); do not act in this campaign Status: handed to migration (owner campaign decides).
- Effort: M
- Acceptance criteria: One intentional queue adapter per environment, matching the actual Production worker topology (Sidekiq worker present, or an explicit owner decision that jobs run inline). A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A19 Privacy / data governance

#### PWA-155 / A19-02: Privacy policy omits feedback reports, Billie Command raw-text retention and still describes Neon/Cloud Run hosting
- Severity / complexity: medium / L2 (unverified, auditor confidence: medium, kind: defect)
- Location: docs/legal/PRIVACY_POLICY.md:81, docs/legal/PRIVACY_POLICY.md:143-166, docs/legal/PRIVACY_POLICY.md:203-222, app/models/feedback/report.rb
- Root cause: The policy has no mention of in-app feedback reports (free text, expected behavior, corrections, optional diagnostics with consent flags, up to 3 attachments of 5 MB, 30-day provisional attachment retention) nor of Billie Command typed-input storage (encrypted normalized_input erased within <=30 days, rows deleted after 180 days; billie_command_turns, samples). Section 1.8 only describes support email.
- Proposed solution: Owner/legal drafts a new policy version: add feedback reports + attachments, Billie Command input retention, update hosting/provider/backup/log-retention rows after cutover, update AI usage metadata row.
- Affected components: PRIVACY_POLICY.md sections 1.8, 4, 5, 8
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: Local-first Production migration (hosting claims); docs/legal is owner-owned
- Effort: M
- Acceptance criteria: Policy lists every category of personal data collected and every storage location/provider. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### A20 Dev infra / CI

#### PWA-174 / A20-01: CI never runs the tests of the safety-critical ops code (failover coordinator, Mac agent, backup, sync applier, release policy, migration...
- Severity / complexity: medium / L2 (unverified, auditor confidence: high, kind: defect)
- Location: .github/workflows/ci-cd-pipeline-main.yml, .github/workflows/security-and-identity.yml, .github/workflows/universal-client.yml, ops/test_*.py
- Root cause: grep for pytest/node --test/ops/ in .github/workflows shows only: identity-api pytest, check_bundle_freshness.py, a guard check in universal-client.yml, and Rails/Universal tests. None of ops/test_*.py, ops/local-production/tests (agent fence/lease/failback, backup, c4_copy, readiness), sync/test_neon_sync.py, the node:test coordinator/worker suites, test_main_commit_claims_hook.sh or ops/migration_safety tests run in CI.
- Proposed solution: Add an ops-tests workflow (pytest for ops, node --test for ops/cloudflare, the shell claims-hook test); run it from main-only policy after the migration campaign stabilises.
- Affected components: .github/workflows/ci-cd-pipeline-main.yml
- Trade-offs and risk: regression risk low (auditor). Financial impact: A regression in fence/applier/migration_safety could ship unnoticed and cause data loss or write outage.
- Dependencies: migration for ops/local-production,ops/cloudflare paths (workflow itself is unowned)
- Effort: M
- Acceptance criteria: A CI job (path-filtered to ops/** and docs/campaigns/**) running the python and node ops tests with PG18. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-175 / A20-02: Dev auto-update has no host-load or freeze guard and shares the 16 GB Mac with Production
- Severity / complexity: medium / L2 (unverified, auditor confidence: low, kind: hypothesis)
- Location: ops/dev-update.sh, ops/dev-update.sh:192-240 (build), .githooks/reference-transaction
- Root cause: Every ref move of main (including docs-only commits by the migration campaign) starts ops/dev-update.sh run under nice 10: npm ci / yarn install, Rails eager load, a full Tauri/cargo release build (CARGO_TARGET_DIR cached), then stops and restarts the :3000/:8100 tmux services. There is no check of memory pressure, load or a 'production window' flag; the only kill switch is the BILLIE_DEV_UPDATE_DISABLE environment variable, which exists only in the committing session's process. nice does not bound memory;
- Proposed solution: Add a HOLD file and memory-pressure gate; the migration campaign can set it for the window.
- Affected components: dev-update.sh run, reference-transaction hook
- Trade-offs and risk: regression risk low (auditor). Financial impact: Possible memory pressure or CPU contention on the Production host during cutover.
- Dependencies: ops/dev-update.sh (unowned) but affects migration host; coordinate with claude-582ff47d
- Effort: M
- Acceptance criteria: A persistent freeze flag file (e.g. ~/.billieweather-dev/dev-update/HOLD) honoured by run/tick, plus a memory-pressure check before the build stage. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-179 / A20-06: Campaign supervisor can start a second headless auto-permission session while the lead is merely waiting on a long operation
- Severity / complexity: medium / L2 (unverified, auditor confidence: low, kind: hypothesis)
- Location: ops/local-production/campaign/supervise.sh:24-36,56-61
- Root cause: Liveness is judged only by the mtime of the lead session's transcript (and subagents). A foreground tool call that runs longer than IDLE_MIN (10 min), or a lead waiting for the owner, writes nothing; the supervisor then launches claude -p --permission-mode auto with the continue prompt against the same checkout, for up to 4 h. During cutover steps (c4_copy, dress rehearsal, deploy) this could produce two actors operating on the same Production tooling.
- Proposed solution: Add a window lock/STOP convention in CUTOVER.md and check running ops processes (pgrep c4_copy, deploy) before launching.
- Affected components: idle_minutes, pass
- Trade-offs and risk: regression risk low (auditor). Financial impact: Possible duplicate operators during the migration window.
- Dependencies: migration: docs/campaigns/local-first-production + ops/local-production (claude-582ff47d); report to that campaign, audit will not fix
- Effort: M
- Acceptance criteria: A single-flight lock held by whoever runs a cutover step, honoured by the supervisor; set STOP before the window. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

### R3 Deep dive (R3a sync, R3b XSS/pages, R3c identity-api)

#### PWA-217 / R3c-04: Email-verification state is a write-only side table; Rails treats every account as authenticated regardless
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: hypothesis)
- Location: services/identity-api/identity_api/accounts.py:117-135, services/identity-api/identity_api/migrations/0002_email_verifications.sql:1-21, app/controllers/email_verifications_controller.rb
- Root cause: identity.email_verifications records verified/unverified, but nothing in Rails reads it (grep outside identity-api finds only a rake task test and docs). Accounts created via the website (Rails) get no row at all, so the table cannot answer 'is this address proven' for the whole user base: there are two partial sources of truth.
- Proposed solution: Decide and document: either mark the table audit-only in README/architecture doc, or add users.email_confirmed_at in a Rails migration (owner decision; touches db/schema.rb, owned by another campaign).
- Affected components: accounts.record_email_unverified, accounts.record_email_verified
- Trade-offs and risk: regression risk medium (auditor).
- Dependencies: Task 01 finance materialization owns db/schema.rb claims (only if a column is added)
- Effort: M
- Acceptance criteria: One authoritative verified-email fact readable by Rails, or documented as audit-only. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-218 / R3c-05: Account-creation and lockout logic is duplicated from Rails and kept aligned by tests only
- Severity / complexity: low / L2 (unverified, auditor confidence: medium, kind: improvement)
- Location: services/identity-api/identity_api/accounts.py:1-30, services/identity-api/identity_api/accounts.py:62-100, services/identity-api/identity_api/validation.py:1-20, services/identity-api/tests/test_compat.py
- Root cause: Python re-implements User.create!, create_default_team, Devise lockout constants (20 attempts, 3600 s; verified equal to config/initializers/devise.rb:219-222), bcrypt cost 11 (matches stretches), password length 8..128 (matches), nickname rules, 'Your Team' i18n string and the 'admin' role id. Today they match, and tests/test_compat.py plus compat_check.rb drive a real Rails runner against Python-created accounts.
- Proposed solution: Add the identity compat test to the Rails-side CI trigger set when app/models/user.rb, team.rb, membership.rb or devise.rb change; optionally have Rails expose a verified-constants endpoint test.
- Affected components: accounts.create_account, accounts.DEFAULT_TEAM_NAME, accounts.MAXIMUM_ATTEMPTS, validation.*
- Trade-offs and risk: regression risk low (auditor).
- Dependencies: none recorded; unowned paths (claim before editing)
- Effort: M
- Acceptance criteria: A single source for account creation, or CI that runs the compat suite on every Rails model/migration change. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

#### PWA-223 / R3c-10: Local-first Production: identity-api fence/standby behavior is correct for writes, but rate-limit writes bypass the Neon write fence
- Severity / complexity: low / L2 (unverified, auditor confidence: low, kind: hypothesis)
- Location: services/identity-api/identity_api/ratelimit.py:158-175, services/identity-api/identity_api/db.py:60-78, services/identity-api/identity_api/standby.py:92-138
- Root cause: check_fence and READ ONLY are applied only inside Database.transaction. PostgresRateLimiter.hit uses self._db.pool.connection() directly (autocommit upsert), so in Cloud Run 'write' mode a request still writes to identity.rate_limit_windows before any fenced transaction runs, and a fenced-out Cloud Run instance would keep writing limiter rows to the Neon DB after the Mac took over (and StandbyMiddleware blocks non-GET before limit() in readonly mode, so readonly itself is safe).
- Proposed solution: Route limiter hits through a fenced transaction when FENCE_EPOCH is set, or document the exemption in APP_CHANGES.md.
- Affected components: PostgresRateLimiter.hit, Database.transaction, check_fence
- Trade-offs and risk: regression risk medium (auditor).
- Dependencies: migration (local-first write fence design, docs/campaigns/local-first-production/APP_CHANGES.md)
- Effort: M
- Acceptance criteria: Fence or readonly refuses every write, including limiter rows. A regression test reproducing the case in the finding fails before and passes after the change; the affected suite passes.

## Part B. L1 items not fixed in R5

Effort S for each. Acceptance = the "expected" behavior plus a regression test. Dependencies show the conflict tag when one exists.


### A02 Code quality

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-005 | A01A02-05 | app/controllers/finance/categories_controller.rb:375 | low | impr | ~18 inline `begin; Date.iso8601(x); rescue; nil; end` blocks across 77 files using Date.iso8601, plus 9 differently-named parse_date helpers with possibly different error behaviour (nil vs raise). | Add one helper (e.g. Finance::Dates.parse_iso(value) -> Date or nil, rescuing Date::Error/TypeError only) and replace the inline blocks in controllers; leave service-level raising variants alone. |  | none (claim path) |
| PWA-006 | A01A02-06 | app/controllers/finance/accounts_controller.rb:193 | low | impr | 39 bare `rescue` / `rescue nil` sites. Notable: accounts_controller#ai_available? returns false on ANY error with no log, so a broken Ai::Router silently disables Billie AI on Accounts instead of surfacing the fault; | Narrow to JSON::ParserError; in ai_available? log the error class via Rails.logger.warn then return false. |  | none (claim path) |
| PWA-007 | A01A02-07 | app/services/finance/feedback_loops.rb:16 | low | hypo | Module (95 lines) added by commit 6d11df09 ('BAIE phase 15') is referenced only by a comment in draft_import.rb:34; no controller, job, task or test calls `FeedbackLoops`. | Owner/BAIE decision: wire it to a consumer plus a test, or delete. Do not delete without confirming with the BAIE owner. |  | FIE V2 / BAIE campaigns (possible); backlog |

### A03 Database integrity

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-018 | A03-A15-08 | db/schema.rb:1716 | low | impr | Both columns carry FKs (3282, 3359) but no index leading with them. Deleting a statement (nullify on settlements) or a currency ledger (cascade from bank account deletion, 3210) makes PostgreSQL scan the whole referencing table... | add_index ... algorithm: :concurrently (partial WHERE col IS NOT NULL). | FK columns used for ON DELETE actions are indexed. | Task 01 (claude-eeacfe1b) owns db/schema.rb |

### A04 Financial correctness

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-026 | A04a-05 | app/services/finance/smart_command/account_handlers.rb:117-146 | medium | defe | `shown` returns the owed amount as a positive number for a liability (-balance) and the balance for an asset. `totals(list)` sums `shown` across whatever `find` returned. | Sum ledger-signed balances (or separate asset/liability totals) in both implementations; keep `shown` for display only; add a mixed-list case to both tests. | Mixed lists report net (assets - liabilities) or separate asset and liability subtotals. | none (claim path) |
| PWA-027 | A04a-06 | clients/universal/src/services/ledger.ts:2192-2209 | medium | defe | In the fallback path of FinanceLedger#netWorth (no fixed assets/crypto/foreign accounts), accounts with openingBalanceSource 'unknown' get includeInNetWorth=false and are silently omitted, and finance-core balances() leaves a... | Return a missing count / null from netWorth when any included account has an unknown balance (mirror Valuation's known_totals vs totals), and add a parity case to the finance-core ledger tests. | Unknown balances are surfaced as unknown/missing (null net worth or a missing count), never 0. | none (claim path) |
| PWA-196 | R3a-06 | clients/universal/src/services/cloudUpload.ts:44 | medium | defe | create_statement answers 409 for both currency_mismatch and all_duplicates (every row is already in the cloud from another file, e.g. overlapping exports). | Read json.error: currency_mismatch -> current error; all_duplicates -> return {created:false}. Count it as skipped. | all_duplicates is treated as 'already in the cloud' (skipped) and the transfer continues. | none (claim path); backlog |
| PWA-029 | A04a-08 | app/services/finance/account_table_data.rb:140-147 | low | defe | recent emits `amount: cents(entry.amount), currency: currency_of(account)`. A foreign-currency entry (source_currency EUR on a CNY card) is shown as CNY with its EUR figure; | Use Amounts::Sql/Resolver semantics: settled_amount/settled_currency when present, else amount/denominated_currency. | Entry shown in its denominated (or settled) currency and amount. | none (claim path) |
| PWA-038 | A04b-04 | clients/universal/src/hooks/useFx.ts:61,76 | low | hypo | useFx loads the sheet with `cache.asOf(new Date().toISOString().slice(0,10))`, which is the UTC date. FxPosition values holdings with `localToday()`, the device date. convertFx returns missing_rate when `sheet.effective_on > on`. | Use localToday() in useFx (both calls) and FinancialDataHub. Have Preferences#status take the person's finance_today. | The sheet is chosen with the same local day that is used for valuation. | none (claim path) |
| PWA-039 | A04b-05 | app/services/finance/budget_drafts.rb:510 | low | defe | User#finance_today exists because 'Rails runs in UTC, so Date.current turns over at 18:00 or 19:00 in Chicago; every person-facing today ... uses this.' Several finance paths still use UTC. | Thread `today: user.finance_today` into these call sites. For created_at-derived dates use `created_at.in_time_zone(...).to_date` via a User helper. | Every person-facing date uses user.finance_today (or the zone of the caller's today). | none (claim path) |
| PWA-040 | A04b-06 | app/services/finance/fixed_assets/portfolio.rb:130 | low | defe | Both net_worth_addition methods return `amount.round(2)` (BigDecimal default ROUND_HALF_UP, 2 places), but the account part of net worth is rounded half-even at Registry::UNITS[to] (Valuation#position). | Replace round(2) with Finance::MoneyUnits.round(amount, currency). Round the USD branch with Registry.fixed(usd_amount, UNITS['USD']). Format the merged totals with Registry.fixed. | Additions rounded with MoneyUnits.round(x, reporting_currency) (half-even), crypto rows rounded at the display currency's minor unit, and totals... | overlaps the Task 01 currency-precision plan (docs/campaigns/task-01/CURRENCY-PRECISION.md, stage 1, F6); |
| PWA-050 | A04c-05 | app/services/billie_command/handlers/recurring_confirm.rb:18-19 | low | hypo | RecurringPoster posts/links earlier dates, then breaks on a smart_match :pending date without advancing next_on. due_dates(today).first is then a date that is already posted. | In prepare, pick the first due date with no live linked transaction (same filter as RecurringRulesController#index @due). | Confirm targets the first unposted due date. | none (claim path) |
| PWA-051 | A04c-06 | app/models/finance/recurring_rule.rb:47-54 | low | defe | due_dates enumerates Domain.occurrences(start_on, last, ..., 5000) from start_on and only then filters >= next_on. A daily rule older than 5000 days (~13.7 years, or a daily rule with start_on entered far in the past) returns no... | Start from Domain.next_occurrence(start_on, from - 1, ...) (or from itself if it is an occurrence) and iterate to `last` with a cap on the window. | Enumeration starts at next_on (anchored on start_on) so the cap applies to the window, not total history. | none (claim path) |
| PWA-052 | A04c-07 | app/models/finance/budget.rb:308-314 | low | hypo | For a legacy category budget, status_on uses `where(category: tree.with_children(category))` (exact case) while BudgetHistory#measure always goes through BudgetScopes (from_legacy) which matches `LOWER(category) IN (...)`. | Make Budget#spending_scope delegate to BudgetScopes#relation(scope_document) for legacy budgets too. | One scope implementation for both. | none (claim path) |
| PWA-194 | R3a-04 | app/controllers/client_api/v1/finance_controller.rb:19-37 | low | defe | The version digest hashes counts and max(updated_at) of statements, transactions, rules, categories, merchants/projects/tags, tag_rules and the Profile. It does not include finance_transaction_tags. | Add TransactionTag count and max(created_at) per user to the digest, or touch Profile in TagApply execute/undo (as Ledger#touch does). Delete or route categories#apply_tag. | Any change a device downloads changes the version. | none (claim path) |
| PWA-201 | R3a-11 | clients/universal/src/services/webSync.ts:87-99 | info | impr | The comment says a value this build does not know is dropped, not guessed. oneOf() falls back to 'posted', 'not_required' and 'unreconciled'. A future status (e.g. 'voided') would make the device count the row as posted spending. | Throw AccountError('unknown') on unknown enum values, as is already done for malformed allocations. | An unknown value fails the download (AccountError unknown) or keeps the stored value. | none (claim path) |

### A05 Security

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-057 | A05-01 | app/controllers/sessions_controller.rb:1 | medium | defe | The app API sign-in (ClientApi::V1::SessionsController) is limited to 10/min per IP, and Google One Tap, demo, multi-account, receipts and AI endpoints all use rate_limit. | Add rate_limit (by remote_ip and by normalized email, scoped names) to SessionsController#create and PasswordsController#create, mirroring ClientApi::V1::SessionsController; | Per-IP and per-email throttles on web sign-in, password reset (and unlock/confirmation resend if routed), with identical responses for known and... | none (edge rule part touches ops/cloudflare which is owned by local-first Production migration...; backlog |
| PWA-066 | A05-10 | app/controllers/client_api/v1/sessions_controller.rb:22 | low | hypo | The app sign-in returns error 'locked' only when the email belongs to a locked account (user&.access_locked?), so a wrong password on a locked account distinguishes it from a nonexistent one. | Return 'locked' only after a correct password (Devise valid_for_authentication? already evaluates the block) or fold into invalid_credentials; | Uniform error for wrong-password-on-locked vs unknown account. | none (claim path) |
| PWA-060 | A05-04 | config/initializers/cors.rb:20 | info | impr | APP_ORIGINS (used in every environment, including production) contains the Vite dev server origin http://localhost:1420. | Move http://localhost:1420 into DEV_APP_ORIGINS unless a production build of the app really runs from that origin (check clients/universal Tauri devUrl vs frontendDist before changing). | Production allows only the Tauri WebView origins. | none (claim path) |

### A06 Frontend UX

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-068 | A06-02 | clients/universal/src/pages/Budgets.tsx:100 | low | defe | onChange stores Number(e.target.value) (empty string -> 0, non-integer such as 1.5 -> 1.5); onBlur calls setMonthStartDay(Math.min(28,Math.max(1,monthStart))). Ledger throws LedgerError for non-integers (e.g. | Round/clamp into state on blur, catch errors and show feedback. | Field reflects the saved (clamped, integer) value or shows the error. | none (claim path) |
| PWA-206 | R3b-02 | clients/universal/src/accounts/localBackend.ts:224-231 | low | defe | When options.credit.save fails (bare catch{}), the code falls back to storing row.note and then swallows a failure of that write as well (.catch(() => undefined)). | Collect failed account ids in an array in the catch block and return { ids, creditLineFailed } (or throw a typed partial-failure warning the UI renders); keep the note fallback. | A failed credit-line save is surfaced (warning count in the result) so the user can re-enter it. | none (claim path) |
| PWA-208 | R3b-04 | clients/universal/src/components/tax/common.tsx:49 | low | hypo | Tax sources (source.url, authority.authority_url, row.url) go straight into <a href> with no https:/http: check; services/tax/api.ts:121 casts answer.sources without validation. | Add a shared safeHttpUrl(u): string/null (new URL(u).protocol in https:/http:) in services/tax and use it at the four render sites (and a matching check in public/tax-billie.js); | Only http(s) URLs become links. | none (claim path) |
| PWA-207 | R3b-03 | clients/universal/src/components/CategoryTree.tsx:51 | info | defe | void store.ledger.setCategoryExpanded(...).catch(() => undefined): optimistic local state is kept, persistence failure is invisible; the tree re-expands after reload. Preference only, no financial data, so severity info. | Revert setExpanded in the catch (one line) or accept as documented best-effort. | Failure logged or state reverted. | none (claim path) |

### A07 Performance

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-076 | A07-03 | clients/universal/src/pages/Accounts.tsx:266-292 | low | defe | In pages/Accounts.tsx `rows` (accounts.map(toRow...) with convertFx per foreign-currency account), `actions`, `draft` and `data` (including fresh `context` and `command` objects) are recreated on every render. | useMemo rows on [accounts, evidence, subledgers, fx, today]; useMemo context/command/data; useCallback/useMemo the actions object; React.memo AccountAssistant and AccountsTable. | Stable props across renders that do not change inputs. | none (claim path) |
| PWA-078 | A07-05 | app/controllers/finance/transactions_controller.rb:12 | low | defe | TransactionsController#index calls post_auto_recurring, which, when the person has any auto_post rule, builds RecurringPoster (Ledger.new, RecurringMatcher.new, Financing::LoanPayments.new) and, for every due date (up to 120 per... | Prefetch existing recurring_on per rule in one query before the dates loop; consider moving auto-post to a scheduled job so GET stays read-only. | One grouped query per rule (select recurring_on where recurring_rule_id IN ... | none (claim path) |
| PWA-079 | A07-06 | app/controllers/finance/categories_controller.rb:356-362 | low | defe | apply_tag maps each posted transaction id to TransactionTag.find_or_create_by (SELECT, then INSERT and callbacks) in the request thread, with no limit on params[:transaction_ids]. | Cap to 500 like Ledger#batch and use insert_all with unique_by on (transaction_id, tag_id). | Capped ids, one INSERT ... ON CONFLICT DO NOTHING. | none (claim path) |

### A08 BAIE / AI engine

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-091 | A08-06 | app/services/ai/agent.rb:44-46,58,71 | low | impr | If one model turn requests more tool calls than remain under MAX_TOOL_CALLS, or the final round (tools: []) returns any tool call, the request fails with :invalid_result. | Execute at most the remaining budget and drop the rest. In the final round, ignore stray tool calls if text is present, otherwise answer with the deterministic no_verified_result / fixed wording (FIE... | Excess calls are truncated, or the loop proceeds to the final round. A tool call in the final round leads to a deterministic fallback summary of the... | FIE V2 modifies agent.rb on fie-v2-baie (grounding only); coordinate |

### A11 Testing and verification

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-112 | A11-01 | .github/workflows/security-and-identity.yml | medium | defe | The only place ops/test_*.py run is ops_suite() in ops/release_regression.sh, invoked manually by ops/release.sh. No .github/workflow references ops/test_ or pytest for ops. | Add a small job (python, no services) running pytest ops/test_*.py to a workflow; most tests use fake curl/temp git repos. | A push to main exercises the ops guard tests, or the repo documents that release_regression is the sole gate. | Local-first Production migration (release tooling is read-only for this campaign); |
| PWA-113 | A11-02 | .github/workflows/security-and-identity.yml:66-67 | medium | defe | The audits job runs `brakeman --no-pager --quiet --no-exit-on-warn --format text`. The step prints warnings and always exits 0. bundler-audit, npm audit --audit-level=high, cargo audit and pip-audit do fail on findings. | Drop --no-exit-on-warn after baselining current warnings into config/brakeman.ignore (needs a Brakeman run, not done here). | New Brakeman warnings fail the job, or are gated through a reviewed config/brakeman.ignore. | none (claim path) |
| PWA-114 | A11-03 | test/integration/budget_security_test.rb:258 | medium | defe | Four tests convert a failing assertion into skip when the defect is detected: S2 (replaying the same Web budget transfer form moves the amount twice: `skip ... | Fix or ticket each finding; delete the stale ability skip or rewrite it against the current Ability; add a CI step that prints skipped tests (-v) and fails on unexpected new skips. | Open defects are tracked as expected failures or visible issues; skip count is monitored. | S2/S6 files app/controllers/finance/budgets_controller.rb and app/services/ai/command_tools.rb: check...; partly fixed (081aab7d) (S2 via F7); remaining skips in backlog |
| PWA-117 | A11-06 | clients/universal/test/ocrOnnx/realModel.test.ts:56 | low | impr | ~15 vitest suites use describe/it.skipIf on missing verified models, a Chromium, canvas, or env flags (H5_REAL, BILLIE_OCR_REAL_ONNX_BROWSER, bench mode). | Document in CONTRIBUTING which job runs the real suites; optionally a scheduled workflow with models fetched. | Real-engine coverage runs somewhere on a schedule or before release. | OCR campaign (packages/finance-core/src/docintel, clients/universal/src/services/ocr) |
| PWA-118 | A11-07 | test/test_helper.rb | low | hypo | No WebMock/VCR (grep of Gemfile, test_helper.rb, test/support, config/environments/test.rb found none). Tests inject fakes per test (FakeHttp in fx/providers_test.rb, stub_method(Net::HTTP, :new, ...) in 5 integration tests,... | A small test_helper hook that stubs Net::HTTP.start/new to raise unless allowlisted (no new gem needed). | Real network blocked globally in tests. | none (claim path) |
| PWA-120 | A11-09 | test/integration/public_registration_closed_test.rb:58 | info | defe | The test asserts the registration-closed page text includes a personal-looking university email address for trial requests. Not a secret, but it is personal data embedded in a test and will break when the copy changes. | Assert on the I18n key or a config constant. | Contact address comes from config/I18n and the test references the same constant. | none (claim path) |

### A12 Dependencies

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-131 | A12-08 | clients/universal/src-tauri/Cargo.lock | medium | hypo | The 2026-11-16 follow-up audit reported libsqlite3-sys 0.30.1 as affected by RUSTSEC-2026-0459 with a fix at 0.39.0 and no upstream path. The current Cargo.lock locks libsqlite3-sys 0.40.0, above the stated fix version. | Owner or security reviewer to confirm with the advisory text and cargo audit on a machine that already has the advisory DB. | Lock contains a non-affected libsqlite3-sys. | none (claim path) |
| PWA-138 | A12-15 | zapier/package.json:14-20 | low | impr | zapier-platform-core is >=12.2.0 and mocha is >=5.2.0 with no upper bound. The zapier tree has its own yarn.lock, so installed versions are pinned, but a fresh install drifts to the newest majors. | Note only. If the Zapier integration is maintained, bound the ranges to the converted-by CLI version. | Bounded ranges for direct deps of a shipped integration scaffold. | none (claim path) |
| PWA-127 | A12-04 | package.json:18 | info | hypo | Neither plugin is named in tailwind.config.js or postcss.config.js. tailwind.config.js loads a theme file produced by bin/theme and has a commented example for extra plugins, so the plugins may be added through that theme file... | Verify the theme config path before any removal. Do not remove on the strength of this grep alone. | Each plugin is loaded by a config path that can be traced. | none (claim path) |
| PWA-132 | A12-09 | .nvmrc | info | impr | Node 24.15.0 (.nvmrc), Ruby 4.0.10 (mise.toml, .ruby-version, Gemfile.lock RUBY VERSION), Rails 8.1.4.1 (Gemfile.lock), Python >=3.12 (identity-api) and >=3.11 (billieforecast). No .python-version file. | Verify the schedules. Add .python-version only if the owner wants a pin. Do not upgrade on this finding alone. | Runtimes inside vendor support windows, with an interpreter pin for Python services. | none (claim path) |

### A13 i18n / l10n

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-142 | A13-02 | app/controllers/registrations_controller.rb:55 | medium | defe | Seven translation keys are referenced with an English `default:` string and exist in none of the 6 locale files, so zh-CN, zh-TW, ja, ko and es users see English (and en users see the hard-coded default, which the completeness... | L1: add the seven keys to the locale group files (suggest a new group billie_knowledge.<locale>.yml for billie.knowledge.* and billie.registration.web_closed /... | Each key defined in en plus the 5 other locales; the English default can be removed. | none (claim path) |
| PWA-146 | A13-06 | app/helpers/finance_helper.rb:285-291 | low | defe | `time.in_time_zone(zone).strftime("%B %-d, %Y, %-l:%M %p %Z")` ignores I18n.locale (strftime never translates), so Settings > Database shows 'November 9, 2026, 2:30 PM PST' to ja/zh/ko/es users. | L1: add billie.helpers.datetime_format per locale and use `l(time.in_time_zone(zone), format: t('billie.helpers.datetime_format'))`. | Locale date-time. | none (claim path) |
| PWA-147 | A13-07 | clients/universal/src/pages/FinancialDataHub.tsx:81-82 | low | defe | `new Date().toISOString().slice(0,10)` is the UTC date. In zones ahead of UTC (zh/ja/ko users, i.e. most non-English users) between 00:00 and the UTC offset, and at month boundaries, 'today' and `currentMonth` are the previous... | L1: replace with localToday() from @billie/finance-core in FinancialDataHub.tsx:81 and useFx.ts:61,76 (FX sheets are keyed by date so check cache.asOf semantics; | Local calendar date. | none (claim path) |
| PWA-149 | A13-09 | clients/universal/src/recurring/RecurringCalendar.tsx:59,61 | low | defe | Heuristic scan (python regex over *.tsx excluding tests/i18n, Capitalised JSX text and placeholder/title/aria-label/alt/label attributes; 'Promise' generics excluded): 81 hits in 20 files; | L1 for recurring: add keys under the recurring copy `c` (e.g. c.calendar.previousMonth/nextMonth, c.periodLabel, c.viewLabel, c.charts.incomeVsExpenses/expenseBreakdown/expenseTrend) with values... | Screen-reader labels localized. | none (claim path) |
| PWA-151 | A13-11 | app/controllers/finance/recurring_rules_controller.rb:228-230 | low | defe | `scope.where("template ->> 'tag_names' ILIKE ?", "%#{params[:tag]}%")` interpolates the raw param (no sanitize_sql_like, no type check: an array param raises/produces odd pattern). | L1: `"%#{ActiveRecord::Base.sanitize_sql_like(params[:tag].to_s.first(100))}%"`; ledger.ts: escape and add ESCAPE clause. | Escaped literal match. | none (claim path) |

### A14 API contracts

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-161 | A14-06 | app/models/finance/receivable_invoice.rb:85-86 | low | hypo | record_payment! uses BigDecimal(amount.to_s) with no scale check (statement uploads enforce <=2 decimals); whether the payments.amount column scale rounds or rejects was not verified. | Add the same exact-amount check. | Reject amounts with more than 2 decimals, as upload does. | none (claim path) |

### A16 Backup / resilience

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-171 | A16-07 | ops/backup-daily.sh | low | impr | Two backup systems exist. The old one dumps Neon through release_db.py and is described in BACKUP_AND_RECOVERY.md (MacBook, Neon PITR layer 1). | Add a cutover step to disable the legacy job and rewrite BACKUP_AND_RECOVERY.md for the local primary; confirm which machine runs the legacy job until then. | One authoritative backup/DR document and one scheduler; the legacy job unloaded and clearly marked superseded when cutover completes. | migration: docs/campaigns/local-first-production + ops/local-production (claude-582ff47d); |
| PWA-172 | A16-08 | ops/local-production/backup/backup.py:196-205,119-132 | low | defe | (1) If pg_dumpall --globals-only or its gpg step fails, gfile=None and the backup still reports passed (manifest globals_file null, no notification): roles/grants are not restorable from that set. | Notify (warning) when globals fail; extend prune to manifestless .gpg files older than retention; gpg-sign the manifest. | Globals failure fails or warns; prune also removes manifestless sets older than retention; optionally sign the manifest with gpg. | migration: docs/campaigns/local-first-production + ops/local-production (claude-582ff47d); |

### A17 Tech debt

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-185 | A17-04 | test/system/action_models_test.rb:113 | low | defe | Three areas of system tests are weakened by the author's own markers. (a) action_models_test.rb:113-131: the author writes that 'the following section of this test seems to be invalid as written' and comments out the Publish /... | Rewrite the action-models section as a valid scenario, or delete the dead commented block; add a Cuprite-compatible check for the mobile menu or document the skip. | Either the assertions are restored in a valid form or the gap is recorded with an owner-approved reason; | none (claim path) |
| PWA-186 | A17-05 | packages/finance-core/src/categories.ts:12 | info | defe | packages/finance-core/src/categories.ts exports CUSTOM_CATEGORY_MAX as a deprecated alias of CATEGORY_MAX. Repository-wide git grep finds only the definition, so the compatibility export is dead code. | Delete the alias and its doc comment in a small commit; run the finance-core Vitest suite for categories. | No deprecated exports without consumers, or a dated removal note. | none (claim path); backlog (R5 F6 skipped per owner call) |
| PWA-187 | A17-06 | agent-loop-lab.html | info | impr | Three tracked top-level files have no code reference anywhere in the repository (excluding docs/audits). agent-loop-lab.html (375 lines, last changed c59d07c9 2026-11-08) has zero references, including by its own name. | Owner to confirm each file is not used by hand; then remove them in one commit. Do not touch render.yaml (preserved Render fallback per AGENTS.md) or dev.Dockerfile (used by bin/docker-dev/build). | Each top-level file is either referenced by a tool or documented as a standalone artifact. | none (claim path) |

### A20 Dev infra / CI

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-176 | A20-03 | ops/main-commit.sh:35-47,121 | low | defe | (1) Both lock implementations reclaim a stale lock with 'if pid dead: rm -rf lock; continue'. Two waiters that both read the same dead pid can both rm -rf; | Use mv of the lock dir to a unique name before rm; store pid plus start time; use arrays instead of $(...). | Reclaim via an atomic rename of the stale dir, validate owner with a start-time token, quote the path array. | none (claim path) |
| PWA-177 | A20-04 | ops/main-commit.sh | low | impr | claims.tsv holds about 37 claims by claude-eeacfe1b dated 2026-12-08 15:57-16:41 (a full day old) and one by claude-2a86b28e-sidebar; | Make the guard missing a hard failure; add claim age to 'claims' output; record the owner-authorised branches in allowed-branches. | A stale-claim report at session start, secret guard failing closed, a bootstrap that sets hooksPath and verifies it. | none (claim path) |
| PWA-178 | A20-05 | ops/agent-run.sh:33-41,57-61 | low | defe | run_once greps the whole JSON output of claude -p with 'usage limit/rate limit/limit reached/overloaded/429/try again later' before looking at is_error:false. | Parse JSON; relax the clean-tree rule; update the stale QA wording. | Parse the JSON is_error/result fields and match limit text only in error output; | none (claim path) |
| PWA-180 | A20-07 | Brewfile | low | impr | mise.toml and .ruby-version agree (ruby 4.0.10), .nvmrc 24.15.0 matches CI node 24, CI Postgres is 18-alpine, local Production PG is 18.7: consistent. | Update Brewfile to postgresql@18/mise or delete it; mark Dockerfile/render.yaml as fallback-only in a header; delete unused upstream workflows after the owner agrees. | One documented toolchain; dead upstream workflows removed or disabled. | none (claim path) |

### R3 Deep dive (R3a sync, R3b XSS/pages, R3c identity-api)

| PWA id | Local id | File:line | Sev | Kind | Root cause | Solution | Acceptance | Dependencies / status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-214 | R3c-01 | services/identity-api/identity_api/main.py:184-187 | medium | defe | The 16 KiB limit (MAX_BODY_BYTES) is enforced only when a Content-Length header is present. A request sent with Transfer-Encoding: chunked (or HTTP/2 without content-length) skips the check and FastAPI/Starlette buffers and... | Wrap receive() in a pure-ASGI size-counting middleware (like origin_guard.py) that returns 413 once cumulative bytes exceed the limit; add a chunked-body test. | Bodies over 16 KiB are refused regardless of framing. | none (claim path) |
| PWA-215 | R3c-02 | services/identity-api/identity_api/config.py:96 | low | hypo | trusted_proxy_hops defaults to 0 and validate_for_runtime (production) never checks it. Behind any proxy (Cloud Run, Cloudflare tunnel on the local Production Mac) a missing TRUSTED_PROXY_HOPS makes client_ip() return the proxy's... | Add production checks: trusted_proxy_hops >= 1 (or explicit BILLIE_ALLOW_NO_PROXY=1), and warn/refuse when BILLIE_ORIGIN_AUTH_SECRET is unset on Cloud Run (K_SERVICE) / local-production. | Production start refuses (or loudly warns) when TRUSTED_PROXY_HOPS < 1 or when neither the origin secret nor an explicit opt-out is set. | migration (local-first Production runtime config: ops/local-production/config/production.env.example,... |
| PWA-220 | R3c-07 | services/identity-api/identity_api/main.py:222-224 | low | defe | limit(request,'register_email', body.email.strip().lower()) uses Python str.strip (Unicode whitespace) whereas validation uses Ruby-style strip including NUL, so variants such as 'a@x.com\0' hit a different limiter bucket (the DB... | Use accounts normalize_email for the limiter key; count only rows the same client secret/IP created for the lock-out, or make the cap soft for the existing-account notice path. | Per-address cap should not be exhaustible by a third party for long, and keys should share normalization. | none (claim path) |
| PWA-221 | R3c-08 | services/identity-api/identity_api/google.py:93,107 | low | defe | response.json() in exchange() (line 107) and _keys() (line 93) is outside the try/except that converts errors to ProviderError; | Wrap response.json() in the same try (ValueError -> ProviderError('token_exchange_failed')); in callback() catch any Exception around the exchange and mark the flow failed. | Provider error page and flow marked failed. | none (claim path) |
| PWA-222 | R3c-09 | services/identity-api/identity_api/maintenance.py | low | impr | purge_registrations clears expired password hashes, deletes pending registrations 7 days after expiry, oauth_flows 1 day after expiry, and email_verifications whose users row is gone (verified correct, tests at... | Call PostgresRateLimiter.cleanup in the job; surface a 'last successful run' age in the readiness report. | Retention covers every identity table within a bounded time. | migration (identity-retention scheduling in ops/local-production) - read only |
| PWA-216 | R3c-03 | services/identity-api/identity_api/google.py:13-16 | info | impr | Module docstring says already-linked and link flows are 'refused for two-factor ... accounts'. Neither blocker checks OTP state; | Edit the docstring (and README if it repeats it) to drop the two-factor clause. | Docs match behavior. | none (claim path) |
| PWA-226 | R3c-13 | services/identity-api/tests/test_registration.py | info | impr | 45 registration tests (including threaded verify/complete and log-redaction assertions), 20+ Google flow tests with a fake provider, standby/job-guard/origin-guard/rate-limit unit tests, and a Rails compat harness... | Add the missing cases listed in findings 1, 6, 8, 10. | - | none (claim path) |

## Appendix. L3 and L4 items without a Fable flag

Not detailed here because they need architecture decisions (L3) or are operationally sensitive (L4: report, never act). Confirmed ones are in `CONFIRMED-DEFECTS.md`.

| PWA id | Local id | Sev / Cx (after verification) | Title | Where documented |
| --- | --- | --- | --- | --- |
| PWA-011 | A03-A15-01 | high / L4 | Production inline Active Job + retry_on(wait:) raises NotImplementedError (not StandardError) out of after_commit: the... | CONFIRMED-DEFECTS.md |
| PWA-002 | A01A02-02 | medium / L3 | Currency conversion implemented ~7 times around Fx::Valuation with different missing-rate semantics | this table only (unverified); Task 01 (claude-eeacfe1b) |
| PWA-022 | A04a-01 | medium / L3 | Net worth / available funds (Fx::Portfolio) ignore currency-subledger postings: raw pocket only, no tail, unpocketed... | CONFIRMED-DEFECTS.md |
| PWA-088 | A08-03 | medium / L3 | Ai::Grounding (main) accepts invented figures: unit multipliers are ignored, date parts become arithmetic evidence, an... | CONFIRMED-DEFECTS.md |
| PWA-158 | A14-03 | medium / L3 | No machine-readable contract for /api/client/v1; shared-types holds no wire types; every client hand-parses responses | this table only (unverified); none |
| PWA-193 | R3a-03 | medium / L3 | Website deletion hard-deletes the device copy even when the person edited it, cascading device-only links, tags, notes... | CONFIRMED-DEFECTS.md |
| PWA-198 | R3a-08 | medium / L4 | Confirms A03-A15-09 (extended): name-adopted device dimensions are deleted on website absence, wiping... | this table only (unverified); none |
| PWA-003 | A01A02-03 | low / L3 | Budget engine duplicated in Rails and TypeScript; TS version uses float arithmetic despite 'integer minor units' claim | this table only (unverified); none |
| PWA-004 | A01A02-04 | low / L3 | God files: client ledger.ts (2888 lines) and store.ts (1798), Rails controllers holding domain logic | this table only (unverified); Task 01 (claude-eeacfe1b) |
| PWA-015 | A03-A15-05 | low / L3 | Long fenced transactions hold the Neon write_fence FOR SHARE across network I/O and whole-job batches, delaying failback | this table only (unverified); Local-first migration (claude-582ff47d) |
| PWA-059 | A05-03 | low / L3 | Website CSP sets only object-src/base-uri/frame-ancestors; no script-src/default-src defense in depth | this table only (unverified); none |
| PWA-200 | R3a-10 | low / L3 | Download fingerprint (count + max(updated_at)) can miss edits when two runtimes with skewed clocks write (local... | this table only (unverified); Local-first migration (claude-582ff47d) |
| PWA-082 | A07-09 | info / L3 | Overview and account pages still pay one O(ledger) SQL aggregate per HTTP request; | this table only (unverified); Local-first migration (claude-582ff47d); Task 01 (claude-eeacfe1b) |
| PWA-083 | A07-10 | info / L4 | Infrastructure versus application: per-query network latency dominates Production page time, and is not an application... | this table only (unverified); Local-first migration (claude-582ff47d) |
