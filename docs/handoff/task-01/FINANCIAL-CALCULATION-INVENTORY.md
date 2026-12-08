# BillieWeather Financial Calculation Inventory

Handoff input for Task 01 (Financial Data Consistency & Materialization Engine). Facts only: what computes
which money figure today, from which rows, for whom, and what is stored. It proposes no design.

- Written: 2026-12-08, against `main` at `bb2fd343`. Read-only research; no code was run.
- Companion: [FINANCIAL-MUTATION-INVENTORY.md](FINANCIAL-MUTATION-INVENTORY.md) (write paths).
- Reuse, not repeated here: [PERFORMANCE_ARCHITECTURE.md](../../operations/PERFORMANCE_ARCHITECTURE.md),
  [PERFORMANCE_2026-12-06.md](../../operations/PERFORMANCE_2026-12-06.md),
  [BILLIEWEATHER-PERFORMANCE-ARCHITECTURE-REPORT.zh.md](../../operations/BILLIEWEATHER-PERFORMANCE-ARCHITECTURE-REPORT.zh.md),
  [CROSS_CAMPAIGN_COORDINATION.md](../CROSS_CAMPAIGN_COORDINATION.md),
  [multi-currency-ledger.md](../../architecture/multi-currency-ledger.md) (amount semantics, section 4),
  [finance-domain-spec.md](../../architecture/finance-domain-spec.md).

Convention: **VERIFIED** = I read the code at the cited `file:line`. **ASSUMPTION** = inferred, or not read
to the end. Paths are relative to the repo root; every Ruby path is under `app/` unless stated.
`Finance::` prefixes are dropped in prose.

---

## 0. Orientation: the five facts that shape everything else

1. **Nothing financial is materialized for reads.** Balances, income/expense totals, net worth and forecasts are
   recomputed from `finance_transactions` on every request. The only stored derived money is listed in
   section 13. (VERIFIED: `account_facts.rb:11-12` says so explicitly; `Rails.cache` is used only for the
   Prophet projection, crypto prices and a few non-money items, section 12.)
2. **One row filter defines "live".** `Transaction.live` = `deleted_at IS NULL AND superseded_by_id IS NULL AND
   settled_into_id IS NULL` (`models/finance/transaction.rb:54`). `included` = live + `excluded = false` + kind in
   `Domain::COUNTED_KINDS` + posting status not `cancelled` (`transaction.rb:56`). Balances use `live`
   (excluded rows still move money); income/expense/spending use `included`. `AccountFacts` re-states the
   `live` filter as raw SQL (`account_facts.rb:166`); `Amounts::Sql` assumes it.
3. **One amount basis, two SQL forms** (`services/finance/amounts/sql.rb`):
   `BASIS_AMOUNT = COALESCE(settled_amount, amount)` for income/expense/spending (line 13) and `POSTED_AMOUNT`
   (confirmed component only: `not_required` + posting status in posted/reversed -> `amount`, else
   `COALESCE(settled_amount, 0)`) for balances (lines 14-18). Denomination =
   `COALESCE(settled_currency, source_currency, statement.currency, bank_account.currency)` (line 23-27).
   The same rules exist a third time in Ruby (`amounts/resolver.rb:23`) and a fourth in TypeScript
   (`packages/finance-core/src/amounts.ts`, mirrored; both replay `packages/finance-core/fixtures/amount-resolution.json`
   per `resolver.rb:4-5`), and a fifth in the Tauri client (`clients/universal/src/services/ledger.ts:2171-2190`).
4. **The reporting currency is `Fx::Preferences#read[:base_currency]`** (`fx/preferences.rb:11`: the default
   `Book`'s `base_currency`, else profile currency, else USD). The *profile* currency (`finance_profiles.currency`)
   is a different notion (denomination of `current_balance` and the fallback for undenominated rows). Many calculators
   mix the two (section 14).
5. **Money is `BigDecimal`/`decimal(15,2)` in Rails**, integer minor units in the Tauri SQLite client, and
   **cents-by-100 integers** at the JSON edge of the overview (`overview_data.rb:147`, `account_table_data.rb:225`).
   Rounding rules differ by layer (section 11).

---

## 1. Finance::AccountFacts (`services/finance/account_facts.rb`, 187 lines)

**Purpose (VERIFIED, lines 1-16):** one grouped SQL pass over an owner's live entries, shared by the balance readers
so a page does not run one SUM per reader/account. Nothing stored.

**Public interface (VERIFIED):**
- `AccountFacts.new(user:, today:, profile_currency:, accounts: nil)` (24). `accounts:` = all of the user's bank
  accounts if the caller loaded them; rows for other users are dropped (26).
- Readers: `accounts` (29), `statements` (35, loaded once, bank_account association pre-attached),
  `summary` (44, = `BalanceSync.summary(user:, currency:, statements:)`), `observed` (49, = `BalanceSync.summary(as_of: today)[:accounts]` by id),
  `groups` (53), `for_account(id)` (57), `movement(account_id, currency)` (61), `after_observation(account_id, currency)` (66),
  `snapshot_movement(account)` (72), `evidence_balance(account)` (79; raises `KeyError` for accounts not in `evidence_dates`),
  `evidence_dates` (86), `mixed_account_ids` (92), `native_sums` (97), `entry_count` (112), `last_entry_on` (114),
  `last_adjustment_on` (116), `sql` (136, public so `BillieQueryPipeline` can pre-send it), private `load` (172).
- `Group` struct (18-19): per `(account_id, currency)`: `entries, last_on, last_adjustment_on, mixed, to_today,
  to_today_after_opening, after_observation, to_evidence, to_evidence_after_opening, native_rows, native_rows_after_opening`.

**Inputs (VERIFIED, `build_sql` 142-170):** `finance_transactions t INNER JOIN finance_bank_accounts LEFT JOIN
finance_statements`, `WHERE user_id = ? AND deleted_at IS NULL AND superseded_by_id IS NULL AND settled_into_id IS NULL`,
`GROUP BY bank_account_id, Amounts::Sql.currency`. All sums are `Amounts::Sql::POSTED_AMOUNT` (posted component), via
`FILTER (WHERE ...)`:
- `to_today` (`booked_on <= today`), `to_today_after_opening` (also `> bank_accounts.opening_balance_on`),
- `after_observation` (`> cutoffs.observed_on`, the latest statement observation up to today),
- `to_evidence`, `to_evidence_after_opening` (`<= cutoffs.evidence_on`, the latest known statement of any date),
- `native_rows` counts: confirmed `((not_required AND posted/reversed) OR settled_amount IS NOT NULL)`.
- The per-account cutoffs come from `BalanceSync.summary` (so building the SQL first runs the statement summary: `cutoffs` 127-130).
- Rows with no denomination anywhere have `currency = nil`; readers apply `profile_currency` (61-63).

**Currency/rounding:** no conversion, no rounding; exact decimals (`decimal` 183). Rows are never FX-converted here.

**Consumers (VERIFIED by grep):** `OverviewData#facts` (`overview_data.rb:132-134`, or injected), `Fx::Portfolio#value`
(`fx/portfolio.rb:31`), `AccountTableData#facts` (`account_table_data.rb:155-163`, also warms the pipeline),
`Amounts::NativeBalances` (`native_balances.rb:18,85-87`), `BalanceSync.reconciliation_evidence(facts:)` (`balance_sync.rb:122-127`),
`NextStepFacts` (`next_step_facts.rb:19`), `AccountsController` (`controllers/finance/accounts_controller.rb:59`),
`SmartCommand::AccountHandlers` (`smart_command/account_handlers.rb:108-109`).

**Per-request sharing (VERIFIED):** explicit only. A page that builds one instance and passes `facts:` shares it.
`DashboardController#index` does *not* (`dashboard_controller.rb:24` builds `OverviewData` without `facts:`), so every JSON
section request builds its own. `Fx::Portfolio#value` builds one `OverviewData` per account currency group but shares one
`AccountFacts` between them (`portfolio.rb:31-33`).

**Caching:** none beyond Active Record's per-request query cache; `BillieQueryPipeline.warm` pre-fills it
(`lib/billie_query_pipeline.rb`, see PERFORMANCE_2026-12-06.md).

**Tests that pin it (VERIFIED, `test/services/finance/account_facts_test.rb`):** overview balances == per-reader queries for every
currency, scope and day (185); snapshot account == `BankAccount#balance(as_of: today)` (205); reconciliation evidence and ledger
balances == `BalanceSync`'s own queries (216); native balances == `NativeBalances`' own queries (237); counts and dates (263);
owner isolation (278); statement-date boundary (294); exact decimals (331); empty ledger (345); query count (354).
`test/performance/query_budget_test.rb` pins round trips per page.

---

## 2. Finance::BalanceSync (`services/finance/balance_sync.rb`, 155 lines)

Two jobs in one class: (a) the **statement-derived cash balance** summary, (b) a **write-through** to `finance_profiles`.

**Public interface (VERIFIED):**
- `BalanceSync.call(user:, profile: nil, accounts: nil)` (21): computes the summary, and if the stored profile balance differs,
  locks `User`, recomputes, and writes `current_balance`, `balance_source = "statement"`, `balance_as_of` (`apply!` 44-52). Never overrides
  `balance_source == "manual"` (35, 45). Zero-write fast path takes no lock (comment 10-20).
- `BalanceSync.summary(user:, as_of: nil, currency: nil, accounts: nil, statements: nil)` (59): read-only. Returns
  `{accounts:[{account, statement, balance, credit_balance, as_of, status}], unassigned_statements, total, credit_total, credit_count, complete, as_of_start, as_of_end}`.
- `BalanceSync.reconciliation_evidence(user, summary: nil, facts: nil)` (121): `{account_id => summary row}` for known-status cash
  accounts whose statement balance differs from the ledger balance on the statement date.
- `BalanceSync.ledger_balances(pairs)` (134): `BankAccount#balance(as_of:)` for many `(account, date)` pairs from one grouped query.
- `BalanceSync.statement_balance_available?(user)` (6).

**Inputs/rules (VERIFIED, `summary` 59-117):**
- All `finance_statements` of the user (optionally `balance_observed_on || closing_balance_on <= as_of`, 70). Grouped by `bank_account_id`;
  the latest statement per account wins: undated ones first, else max `[observation_date, created_at, id]` (76-79).
- `observation_date = balance_observed_on || closing_balance_on` (150).
- Status per account (81-93): `excluded_credit` (account.kind credit), `unknown_kind` (kind != cash), `missing_date`, `future_date`
  (`date > user.finance_today`), `missing_balance` (no closing balance, or `closing_balance_on < date`), else `known`.
- **Currency (102-106):** only statements whose `currency == profile currency` enter `total`; `complete` requires the same.
  Summary is therefore per profile currency, not reporting currency.
- `total` = plain sum of `closing_balance` of known accounts; **no FX, no ledger movement after the statement** (that is `OverviewData#statement_balance`).

**`ledger_balances` (134-148):** `Transaction.live` joined to statement and account; excludes pre-opening rows of snapshot accounts; keeps only rows in
the account's own currency (`account.currency IS NULL OR Sql.currency = account.currency`); sums `POSTED_AMOUNT` per `(account, booked_on)` then adds days
`<= as_of` in Ruby. Unknown (nil) for `balance_pending` or snapshot-after-date (144).

**Consumers (VERIFIED by grep):** `BaseController#load_account_balances` (`controllers/finance/base_controller.rb:182-186`) on **every finance HTML page
and non-overriding controller**; `StatementsController` (59, 85), `ProfilesController` (28, 33), `ClientApi::V1::FinanceController` (113, 166),
`StatementImporter` (`statement_importer.rb:76`), demo studio seeders; read-only `summary`: `Report#initialize` (`report.rb:22`),
`CashFlowForecast#to_h` (`cash_flow_forecast.rb:94`), `SmartCommand::ReadHandlers#balance` (`read_handlers.rb:91`), `AccountFacts#summary/observed`,
`AccountOverview` (arranges the summary, `account_overview.rb:6`). `Profile#displayed_balance(summary)` (`models/finance/profile.rb:33-35`) picks manual
`current_balance` over `summary[:total]`.

**Per-request sharing:** `BaseController` stores `@balance_summary` and `@profile` (updated in place) and passes `@balance_summary` to `Report` (`reports_controller.rb:19`).
`AccountFacts` re-runs `summary` once per instance.

**Persisted side effect:** `finance_profiles.current_balance`, `balance_source`, `balance_as_of` (section 13).

**Tests:** `test/services/finance/balance_sync_test.rb`, `reconciliation_balance_checks_test.rb`, `reconciliation_evidence_batch_test.rb`; equivalence via `account_facts_test.rb:216`.

---

## 3. Currency conversion stack (`services/finance/fx/*`)

### 3.1 Fx::Registry (`fx/registry.rb`)
`UNITS` = minor-unit exponents from the shared finance-core data (`iso` + `market` + `historical`, line 8). `Registry.decimal` (11), `Registry.fixed(value, places)`
(17-18) = `(value * 10**places).round(half: :even)`: **banker's rounding** is the repo's money rounding standard.

### 3.2 Fx::Snapshot (`fx/snapshot.rb`, 51 lines) and Fx::Store (`fx/store.rb`, 91 lines)
- `Snapshot.new(base:, effective_on:, rates:, provider:, fetched_at:, observed_on: {}, quote_dates: nil, published_at: nil)`: immutable daily rate sheet.
  `id` = SHA256 of `[provider, base, effective_on, rates, observed_on, quote_dates]` (39-41). Rates are decimal strings; base rate forced to "1".
- `Store` persists to `finance_fx_snapshots` (insert-only: `save` 40-43, `insert_all` unique by id). `latest(on:, id: nil)` (57) -> `record_on` (45) -> `latest_scope(on:)` (52):
  `effective_on <= on`, ordered by `effective_on DESC`, **Frankfurter-provider first**, `synchronized_at DESC`, `id DESC`.
  `latest_many(dates)` (64) is the same ordering in one `LATERAL` query. `pending_history` (21) lists booking dates without a sheet (sync work list).
- **Staleness fact (VERIFIED):** a later-synced sheet for the same `effective_on` changes `latest(on:)` for past dates unless the caller pins `id:`.
  Only `Fx::History#convert(snapshot_id:)` and `Fx::Portfolio#value(snapshot_id:)` accept a pin (`history.rb:9`, `portfolio.rb:25`).

### 3.3 Fx::Valuation (`fx/valuation.rb`, 106 lines): the only conversion arithmetic
- `Valuation.new(snapshot:, on:)`; `convert(amount:, from:, to:, settlement: nil, confirmed: nil)` (9) returns an evidence hash with
  `converted_amount` already `Registry.fixed(exact, UNITS[to])` (line 11): **each conversion is rounded to the target minor unit.**
- Rate precedence (66-85): confirmed settlement quote, then `confirmed` quote (a transaction's own FX), each only for its own pair and date
  (`quote[:on] == @on`); else the snapshot's cross rate `rates[to] / rates[from]` (98). Warnings include `stale_reference` when the rate's observation is `> 3` days
  older than `on` (97). `from == to` is an identity with no evidence (63-65).
- `position(holdings:, to:)` (16): **aggregates exact rationals first, rounds only the totals** (`assets`, `liabilities`, `net_worth`, 33-35), per-row
  `converted_amount` is the per-row rounded value. So position totals do not equal the sum of their rounded rows.
  Missing rate -> row `converted_amount: nil`, `complete: false`, `totals: nil`, `known_totals` = partial.
- `Valuation.change(...)` (41) splits FX vs balance change.

### 3.4 Fx::LedgerValues (`fx/ledger_values.rb`, 103 lines): income/expense/spending in the reporting currency
**Interface (VERIFIED):** `LedgerValues.new(currency:, store: Store.new, assumption_on: nil, snapshot: nil)` (12); `#grouped(scope, *keys)` (23) -> `{key => BigDecimal}`;
`#sum(scope)` (66) = `grouped(scope).values.sum`; `#convert(date, amount, from, settlement = nil, confirmed = nil)` (55); readers `missing_ids`, `evidence` (`{transaction_id => evidence hash}` for non-identity conversions).
Constants `AMOUNT = Sql::BASIS_AMOUNT`, `SOURCE = Sql.currency` (8-9).

**Two paths that partition the scope (VERIFIED, 18-53, 70-93):**
1. *Direct (SQL) path:* rows already in the reporting currency and whose amount needs no rounding at that currency's precision
   (`SOURCE = currency AND AMOUNT = ROUND(AMOUNT, places)`, 71-74) are summed in the database (`direct_sums` 78-93), grouped by the caller's keys.
   Skipped (everything goes row-by-row) when the scope has its own group/limit/offset/distinct/select/order/having, or the currency is not in `Registry::UNITS` (80-81).
2. *Row-by-row path:* the remaining rows are plucked `(keys..., id, booked_on, AMOUNT, SOURCE, settlement_fx, confirmed_fx, settled_currency IS NOT NULL)`, converted one at a time
   with `Valuation#convert` at the **row's own `booked_on`** (or `assumption_on`), each rounded to the target minor unit, then summed. Unconvertible rows go to `missing_ids`, never 1:1.
   Result key order is "first entry id" order to reproduce the old pass (47-51).
- Rate sheet per row date: `@store.latest(on:)`, **discarded if older than 7 days** (`on - sheet.effective_on > 7`, line 61); `prefetch_sheets` batches (96). When `settled` is true the transaction-specific quote is dropped (34-35).
- `assumption_on:`/`snapshot:` (used by the forecast) pin every row to one date/sheet and disable transaction quotes (63).

**Consumers (VERIFIED by grep):** `Snapshot#to_h` (`snapshot.rb:29`), `LedgerReport` (`ledger_report.rb:16`), `SpendingBreakdown` (`spending_breakdown.rb:24`), `Budget#status_on` and `Budget::Actuals`
(`models/finance/budget.rb:197,268,296,310`), `BudgetScopes#spending/consolidated_spending` (`budget_scopes.rb:162,172`), `CategoriesController` (`categories_controller.rb:216,575`),
`TaxPreparationController#download_evidence` (`tax_preparation_controller.rb:116`, uses `#convert` per entry), `InsightChat` (`insight_chat.rb:140`), `CashFlowForecast` (`cash_flow_forecast.rb:87`, pinned),
`ForecastReconciliation` (`forecast_reconciliation.rb:128`), `SmartCommand::ReadHandlers#total` (`read_handlers.rb:61`), `BillieCommand::Handlers::AmountQuery` (`amount_query.rb:19,55`),
`Reports::FactProvider` (`fact_provider.rb:92-93`), `Accounting::Poster` (mentions the same carry-forward in a comment, `poster.rb:24`).

**Per-request sharing:** none. Each consumer constructs its own `LedgerValues`; `@sheets` is per instance. `LedgerReport` exposes `valuation` so a caller can read `missing_ids`.

**Tests:** `test/services/finance/fx/ledger_values_fast_path_test.rb` (grouped == row-by-row for every key shape/currency/scope: 95; half-even per entry: 123; owner isolation: 135; no row load for one-currency ledger: 141),
`fx/store_latest_many_test.rb`, `fx/valuation_test.rb`, `multi_currency/lifecycle_test.rb`, `integration/finance_fx_test.rb`.

### 3.5 Fx::Portfolio (`fx/portfolio.rb`, 94 lines): consolidated position, available funds
**Interface:** `Portfolio.new(user:, on:, store: Store.new, facts: nil)` (21); `#value(to:, account_id: nil, snapshot_id: nil, show_change: false, snapshot: nil)` (25) -> `Valuation#position` hash plus
`available_funds`, `available_known_funds`, `liquid_balances_missing`, `as_of`, `provider`, `effective_on`, optional `attribution` (FX vs balance change).
`Portfolio::Pocket` (4-18) is the model for `finance_currency_balances` (user-entered foreign-currency observations).

**Inputs (VERIFIED, 25-91):**
- Accounts: `user.finance_bank_accounts.ordered`, grouped by account currency; each group's per-account balance = `OverviewData#balances` (33-34) for that currency (accounts with no currency contribute `amount: nil`, i.e. unconverted).
- Pockets: latest `finance_currency_balances` per `(account, currency)` observed `<= on` (40-43), added as extra holdings.
- Net-worth set = accounts with `include_in_net_worth` (or the single requested account). **Cash (available funds)** = non-archived accounts of type `cash|checking|savings|payment_app` (47-49); `LIQUID_TYPES` is duplicated as `CashFlowForecast::LIQUID_TYPES` (`cash_flow_forecast.rb:8`).
- Whole-ledger only (no `account_id`): a **manual profile balance override** replaces the profile-currency liquid accounts when `profile.manual_balance?` and (`balance_as_of == on` or `on == today`) and none of those accounts is manual (53-63); **`profile.cash_on_hand`** is added when dated `<= on` or, for today, positive (55-56, 64-68). Both are added as pseudo-accounts `profile_balance` / `cash_on_hand`.
- Rates: `snapshot || store.latest(on:, id: snapshot_id)`; **no 7-day cutoff** here (contrast LedgerValues); staleness only shows up as warnings.
- Does **not** include fixed assets or crypto.

**Consumers (VERIFIED):** `BankAccount.net_worth_for` (`bank_account.rb:202-207`), `FxController` (`controllers/finance/fx_controller.rb:52`), `AccountTableData#consolidated` (`account_table_data.rb:83`), `LedgerReport#net_worth` (`ledger_report.rb:66`),
`Reports::FactProvider` (`fact_provider.rb:164`), `Report#available_balance` (`report.rb:40`), `CashFlowForecast#to_h` (`cash_flow_forecast.rb:98`), `SmartCommand::ReadHandlers#balance` (`read_handlers.rb:86`),
`BillieCommand::Handlers::BalanceQuery` (`balance_query.rb:17`), `Ai::FinancialReads#fx_position` (`financial_reads.rb:169`), baie tool contract `billie_fx_position` (`config/baie/tool_contracts.json:4994`).

**Tests:** `account_facts_test.rb` (Portfolio shares facts), `integration/finance_fx_test.rb`, `finance_currency_display_test.rb`, `multi_currency/lifecycle_test.rb`, `review_fixes_test.rb`, `migration_test.rb`.

### 3.6 Other conversion entry points (VERIFIED by grep for `Valuation.new` / `History.new`)
| Entry point | Where | Rate sheet rule |
| --- | --- | --- |
| `Fx::History#convert(on:, amount:, from:, to:, snapshot_id:)` | `fx/history.rb:9` | `store.latest(on:, id:)`, **7-day cutoff** (line 13) |
| `Fx::LedgerValues#convert` | `ledger_values.rb:55` | 7-day cutoff, per row date |
| `FixedAssets::Converter#convert` | `fixed_assets/converter.rb:15` | `store.latest(on:)` once, **no cutoff**; returns `BigDecimal` of the rounded converted amount |
| `MarketData::Valuation` | `market_data/valuation.rb:11` | `Fx::Valuation.new(snapshot:, on: Date.current)` (note: `Date.current`, not user's `finance_today`) |
| `Receivables::Currency#convert` | `receivables/currency.rb:27,40`; `receivables/analysis.rb:237` | own rate cache per `(currency, date)` |
| `Accounting::Poster` | `accounting/poster.rb:390` | rate at recognition date; carry-forward <= 7 days per its header comment (`poster.rb:24`) |
| `Settlements::Reconciler#market` | `settlements/reconciler.rb:123` | scoring only |
| `AccountTableData` (`equivalent`, `consolidate`) | `account_table_data.rb:35,58,186-209` | `store.latest(on: today)`, no cutoff |
| `Report#in_reporting_currency` | `report.rb:45-49` | today's sheet |
| `Snapshot#to_h` current_balance | `snapshot.rb:50-52` | `Fx::History` at `finance_today` |
| `CashFlowForecast` (balance, rules, expected collections) | `cash_flow_forecast.rb:102,300,340` | one pinned sheet |
| `Reports::FactProvider` recurring + rates | `fact_provider.rb:237,265` | today / last day |
| `RecurringSummary` | `recurring_summary.rb:49` | today's sheet |
| `Ai::FinancialReads` | `financial_reads.rb:161,180,222` | `History` / `Valuation` with today's sheet |
| Tauri client | `packages/finance-core/src/fx.ts` (`convertFx`, `fxPosition`, `fxPositionChange`) and `clients/universal/src/services/fxLedger.ts` | TS mirror of the Ruby valuation |

---

## 4. Amounts::* (`services/finance/amounts/`)

| Module | File:line | Interface | Role |
| --- | --- | --- | --- |
| `Amounts::Sql` | `sql.rb:11-31` | `BASIS_AMOUNT`, `POSTED_AMOUNT`, `currency(fallback = nil)`, `basis_amount`, `posted_amount` | SQL form of the resolution rules (section 0 fact 3). Assumes `finance_transactions` LEFT JOINed to `finance_statements` and `finance_bank_accounts`. |
| `Amounts::Resolver` | `resolver.rb:23` | `resolve(facts) -> {original, recorded, confirmed, estimated, estimate_incomplete, posting, display_basis, estimated_display, effective_rate, warnings}`, `derive_rate`, `fixed` | Pure per-transaction resolution; raises `mixed_settlement` for allocations in two currencies (44). Rounds at `min(UNITS, 4)` places (159-161). |
| `Amounts::Facts` | `facts.rb:9-35` | `for(transaction, allocations:)`, `resolve`, `allocations_for(ids)` | Builds Resolver input from rows; confirmed settlement allocations via `SettlementAllocation JOIN Settlement.confirmed`. |
| `Amounts::Display` | `display.rb:10` | `convert(resolution, to:, valuation:)` -> `{amount, known_amount, currency, estimated, market, complete, components}` | Resolver result -> reporting currency via `Fx::Valuation`; never written back. |
| `Amounts::NativeBalances` | `native_balances.rb:10` | `new(user:, as_of: nil, account_ids: nil, facts: nil, accounts: nil)`, `by_account` (30), `for_account` (59), `pending` (62), `accounts` (21) | Native-currency balance of each currency subledger per account. |
| `Amounts::Migration` | `migration.rb` | backfill of ledgers/pockets | one-off (ASSUMPTION: not on any read path; only `AccountCurrencyLedger.ensure!` at `migration.rb:39` seen). |

**NativeBalances rules (VERIFIED, 1-9, 30-57, 84-115):**
- Primary currency = `account.currency`: `opening_balance + Σ POSTED rows in that currency` (`primary_amount` 97-101; nil for `balance_pending` or snapshot-after-`as_of`).
- Other currencies: latest `finance_currency_balances` pocket observed `<= as_of` plus `Σ POSTED` rows in that currency dated after the pocket (`COALESCE(settled_on, booked_on) > observed_on`, `pocket_tail_sums` 110-115); without a pocket just `Σ POSTED`.
- Only confirmed postings create a currency line (91). `AccountCurrencyLedger` (status `active`) rows add currency lines that have no postings yet (35-36).
- With `facts:` and `facts.today == as_of` the sums come from `AccountFacts#native_sums` (13, 18, 85-88) instead of a query.
- `pending` (62-74) uses the Ruby `Resolver` per transaction (`Facts.resolve`), the only per-row use of the Resolver in a read path.

**Consumers:** `BankAccount#native_balances` (`bank_account.rb:188-190`), `AccountTableData#rows` (`account_table_data.rb:37`), `Ai::FinancialReads#account_currencies` (`financial_reads.rb:178`), `Ai::FinancialReads#transaction_amounts` (uses `Facts`/`Display`, 221-229),
`Transaction#resolved_amounts` (`transaction.rb:131` delegates to `Amounts::Facts.resolve`; called at `financial_reads.rb:224`), `Accounting::AutomaticPosting.transaction_facts` (`automatic_posting.rb:56-60`), `Settlements`, receipts.

**Tests:** `test/services/finance/multi_currency/amount_resolution_contract_test.rb` (replays the shared fixture), `lifecycle_test.rb`, `migration_test.rb`, `review_fixes_test.rb`, `account_facts_test.rb:237`; TS side: `packages/finance-core` tests and `clients/universal/test/multiCurrencyLedger.test.ts`, `fxLedger.test.ts`.

---

## 5. Account balances, opening balances, balance snapshots, currency ledgers

All of these exist today (VERIFIED unless noted). "Balance" is **not one function**; there are six readers with different statement/manual precedence.

| # | Reader | File:line | Semantics |
| --- | --- | --- | --- |
| 1 | `BankAccount#balance(as_of: nil)` | `models/finance/bank_account.rb:178-186` | `opening_balance + Σ POSTED` of live rows in the account's own currency up to `as_of`; snapshot accounts count only rows `> opening_balance_on`; nil if `balance_pending` or snapshot-after-`as_of`. Excluded rows still move money. One query per call. |
| 2 | `BankAccount.balances_for(user, as_of: nil)` | `bank_account.rb:192-199` | Same rules as (1) for all accounts in one grouped query, **but** the account-currency filter is `account.currency IS NULL OR Sql.currency = account.currency` (line 194) and rows with no account are dropped; no `AccountFacts`. |
| 3 | `AccountFacts#movement/snapshot_movement` + `OverviewData#balances` | `overview_data.rb:104-128`, `account_facts.rb:61-73` | Per account in one currency: `nil` when (`balance_pending && manual`) or mixed-currency statement account or opening date in the future; snapshot -> `opening + snapshot_movement`; manual or has `opening_balance_on` -> `opening + movement(account, currency)`; **else statement-based**: `statement_balance` (162-172) = latest observed statement balance (liabilities: `-credit_balance`) + posted movement after the observation date. |
| 4 | `BalanceSync.summary[:total]` | section 2 | Sum of latest statement closing balances of known cash accounts in the profile currency. No ledger movement after the statement. |
| 5 | `Profile#current_balance` (persisted) / `displayed_balance(summary)` | `profile.rb:33-35`, `balance_sync.rb:44` | Manual entry wins; else `BalanceSync` writes the summary total here. |
| 6 | `Amounts::NativeBalances` per currency | section 4 | Per-currency subledger balances. |
| 7 | `BalanceSync.ledger_balances` / `AccountFacts#evidence_balance` | section 2 | `BankAccount#balance` at statement date, for reconciliation only. |
| 8 | Tauri client `Ledger.netWorth`, `valueLocalPosition`, `nativeBalanceEntries` | `clients/universal/src/services/ledger.ts:2196-2230`, `services/fxLedger.ts:38` | Independent SQLite implementation of (1)-(3) and (6). |

**Opening balances and confirmed-balance snapshots (VERIFIED):**
- Columns on `finance_bank_accounts` (`db/schema.rb:866-878`): `opening_balance decimal(15,2)`, `opening_balance_on date`, `balance_pending bool`, `balance_snapshot bool`, `balance_source` (`default|manual|statement_import|bank_sync|calculated`, check constraint 894).
- A "confirmed balance snapshot" is not a table: it is `balance_snapshot = true` + `opening_balance_on` (the date the person confirmed the balance). `Ledger#adjust_balance` (`ledger.rb:316-336`) either rewrites the account's opening fields (`balance_pending` or on the snapshot date) with an `AuditEvent` `balance_confirmed`, or creates a `kind: "adjustment"` transaction for the delta. `AccountFacts#last_adjustment_on` and `AccountTableData` (`account_table_data.rb:43-53`) derive "confirmed on / by" from these.
- `AccountCapture` creates accounts with those fields (`account_capture.rb:148`).
- `finance_connected_accounts.current_balance/available_balance` (`db/schema.rb:1140-1150`) are bank-sync observations; ASSUMPTION: not read by any of the calculators above (grep shows `current_balance` mentions in `connect/*`, `billie_response.rb`, `financing_controller.rb`, `finance_helper.rb`; not read in detail).

**AccountCurrencyLedger (`models/finance/account_currency_ledger.rb`, `finance_account_currency_ledgers`, `db/schema.rb:783`):** one row per `(bank_account, currency_code)` with `status active|closed`, `origin primary|posting|observation|user`, optional `ledger_account_id`. **Existence only; it stores no amount.** Created idempotently by `ensure!` (line 22) from `AccountCapture` (`account_capture.rb:210,215`), `Accounting::ChartOfAccounts` (`chart_of_accounts.rb:38,67`), `Settlements::Recorder` (`recorder.rb:47,118,166`), `Amounts::Migration`. Read by `NativeBalances` (35) to list currency lines, and by `AccountTableData`'s pipeline warm (`account_table_data.rb:160`).

**Consumers of reader (2) `balances_for` (VERIFIED):** `FinancingController` (`financing_controller.rb:298,420,549`), `Financing::LoanPayments` (`loan_payments.rb:91`), `Financing::RepaymentRecorder` (`repayment_recorder.rb:65`), `FixedAssets::Portfolio#balances` (`fixed_assets/portfolio.rb:73`), `BillieCommand::Handlers::AccountQuery` (`account_query.rb:11`) and `BalanceQuery` (`balance_query.rb:13`), plus tests.
**Consumers of reader (1) `balance`:** `Ledger#adjust_balance` (`ledger.rb:321`), `SmartCommand::AccountHandlers` (`account_handlers.rb:258`), demo studio (`consistency.rb:25`, `library_importer.rb:465`).

**Tests:** `overview_snapshot_balances_test.rb` (OverviewData snapshot balance == `BankAccount#balance`), `account_facts_test.rb:185-216`, `integration/finance_account_balances_test.rb`, `finance_accounts_overview_test.rb`, `domain_contract_test.rb:78-115` (Appendix 2 scenario, shared with the TS side, covers `balances_for` and `net_worth_for`), `ledger_test.rb`.
No test found that asserts `balances_for` == `AccountFacts`/`OverviewData#balances` for statement-based accounts (ASSUMPTION; grep of `test/` for `balances_for` showed only the files listed above, none comparing to `OverviewData`).

---

## 6. Financial Overview (`services/finance/overview_data.rb`, `controllers/finance/dashboard_controller.rb`)

**Controller (VERIFIED, `dashboard_controller.rb:5-33`):** `GET /finance/dashboard.json?section=<one of OverviewData::SECTIONS>` builds `OverviewData.new(user:, profile:, accounts:, account:, currency:, period:, today:)`
(no `facts:`) and renders `data.public_send(section).to_json` (24-26). `load_finance_profile` is overridden to be read-only for JSON (48-54), so the JSON path does **not** call `BalanceSync.call`. The HTML page sends `page_queries` through `BillieQueryPipeline` (39-44). Scoping: `account_id`, `currency` must be in `@currencies` (profile currency, account currencies, statement currencies).

**`OverviewData` (`overview_data.rb`, 174 lines): `new(user:, profile:, accounts:, account:, currency:, period:, today:, facts: nil)` (8). Sections, all filtered to one `currency` by `in_currency` (14-18: `Sql.currency("?") = currency`, row denomination via settlement/source/statement/account, fallback profile currency) and `live`:**

| Section | Line | Computation |
| --- | --- | --- |
| `flow` | 20 | `rows.included.group(booked_on, kind).sum(BASIS_AMOUNT)`; per date `income`, `expenses = -expense - refund`, in cents (`cents` = `(amount*100).round`, half-up, 147). When a period is set, it also loads the previous period (`previous_start`). **No FX**: only rows already in `currency`. |
| `position` | 30 | `holdings` from `balances` (type, liability, included, archived, balance cents) plus `extraCash` (profile `cash_on_hand`) and `cashOverride` (manual profile balance + cash on hand) when `legacy_cash` (reporting == profile currency, no account filter). The client sums these. |
| `spending` | 44 | `in_period.included.expense_kind.group(:category).sum(BASIS_AMOUNT)`, category path via `CategoryTree`. Negated cents. |
| `recent` | 51 | six newest rows; amount = `settled_amount || amount`. |
| `bills` | 58 | `RecurringRule#upcoming(91)` expense templates in this currency. Uses the rule template amount, not ledger rows. |
| `budget` | 72 | only when unambiguous: exactly one active, ledger-wide monthly `Budget`; value = `limit + Σ BASIS expense this month`. Own formula, not `Budget#status_on`. |
| `insight` | 81 | latest general `Insight` summary text (stored AI content), only when single-currency. |
| `forecast` | 94 | `CashFlowForecast.new(days: 90, fold_expected_collections: whole_ledger?).movements` (zero baseline); slice forecast for a scope uses the linear engine only (`cash_flow_forecast.rb:62-68`). Needs >= 3 days within 90 days and a span >= 14 days (96). |
| `balances` | 104 | the per-account balances described in section 5 reader 3; shared by `position`, `Fx::Portfolio`, `AccountTableData`. |

**Also consumed by:** `Fx::Portfolio#value` (`portfolio.rb:33`), `AccountTableData#overview` (`account_table_data.rb:213-215`), `SmartCommand::AccountHandlers` (`account_handlers.rb:111`), `NextStepFacts` (`next_step_facts.rb:7,20`), `TransactionsController` (`transactions_controller.rb:16`, `in_currency` only).
**The client (`clients/universal/src/overview/model.ts`, 279 lines) recomputes totals/buckets/position from these JSON sections and from SQLite when local** (ASSUMPTION on exact division of labor: `model.ts` exports `totals`, `buckets`, `position`, `project`, `schedule`, `recurringSteps`).

**Tests:** `test/integration/financial_overview_redesign_test.rb`, `finance_dashboard_period_test.rb`, `baie_tool_verification/overview_parity_test.rb` (page JSON sections == `billie_financial_summary` == `spending.query/income.query` for one book and range, mocked provider), `forecast_unification_test.rb` (Overview/other forecasts == `CashFlowForecast`), `overview_snapshot_balances_test.rb`, `account_facts_test.rb`.

---

## 7. Net worth (every implementation)

Grep of `net_worth` in `app/` plus callers; four Ruby implementations plus the Tauri one, **with different components**:

| Implementation | File:line | Components | Currency | Consumers |
| --- | --- | --- | --- | --- |
| `BankAccount.net_worth_for(user, as_of:)` | `bank_account.rb:202-207` | `Fx::Portfolio#value` totals only (accounts + pockets + profile cash override/cash on hand); returns `{assets, liabilities, net_worth, currency, missing}`, nil totals when any row unconvertible | reporting | `ManualController#show` (`manual_controller.rb:7`), `fixed_assets/_net_worth_summary.html.erb:12`, `BillieCommand::Handlers::NetWorthQuery` (`net_worth_query.rb:10`) |
| `NetWorthQuery#run` | `billie_command/handlers/net_worth_query.rb:9-30` | `net_worth_for` + `FixedAssets::Portfolio#net_worth_addition` (only if module `fixed_assets` enabled) + `MarketData::Portfolio#net_worth_addition` (crypto); total nil unless complete and same currency; today only (no `as_of`) | reporting | Billie Command card |
| `LedgerReport#net_worth` | `ledger_report.rb:65-89` | `Fx::Portfolio.value(on: min(end_date, today))` + fixed-asset addition + crypto **only if the date is today** | reporting | Reports page, `Reports::FactProvider#net_worth_on` (`fact_provider.rb:145`) for month-end history |
| `Reports::FactProvider#account_balances` | `fact_provider.rb:160-197` | `Fx::Portfolio` rows per account + fixed assets (+ "unvalued" line) + crypto if `day == today`; liabilities as positive owed | reporting | Reports Studio facts (`reports_studio_controller.rb:45`) |
| `AccountTableData#consolidated` | `account_table_data.rb:81-110` | `Fx::Portfolio.known_totals` + **crypto only (no fixed assets)** | reporting | Accounts & Assets page header |
| `Ai::FinancialReads#fx_position` | `financial_reads.rb:166-171` | `Fx::Portfolio#value(show_change: true)` rows and totals **only** (no fixed assets, no crypto) | `to` (default reporting) | `billie_fx_position` tool |
| `Ai::FinancialReads#account_currencies` | `financial_reads.rb:175-208` | per account: native balances valued with `Valuation#position`, plus that account's crypto rows | `to` | `billie_account_currencies` tool |
| Tauri `Ledger#netWorth` / `netWorthHistory` / `valueLocalPosition` | `clients/universal/src/services/ledger.ts:2196,2216` | SQLite accounts + local fixed assets + local crypto | book currency | desktop UI |
| Fixed Assets net-worth summary partial | `views/finance/fixed_assets/_net_worth_summary.html.erb` | `net_worth_for` + `FixedAssets::Portfolio` (ASSUMPTION: also `net_worth_addition`; header comment of `net_worth_query.rb:3-4` says "same formula as the Fixed Assets net-worth summary") | reporting | Fixed Assets page |

### 7.1 Assets and liabilities components
- **Fixed assets** (`fixed_assets/portfolio.rb`, 140+ lines): `net_worth_addition` (119-131) = gross **market value** (`Values.latest_market`) x `asset.share` rounded to the asset currency's minor unit, converted by `Converter`, only for assets `include_in_net_worth`, not archived, `acquired_on <= today`, not disposed (123), final `amount.round(2)` (130, **hard-coded 2 places regardless of currency**). Book value comes from `FixedAssets::BookValue` (`fixed_assets/book_value.rb:39-45`, `Accounting::Engine`); `outstanding_debt` (48) uses `BankAccount.balances_for` of linked loan accounts (73); `totals`/`summary`/`allocation` use `Metrics` per asset (36-38). Loans are loan accounts in the accounts' net worth, so equity is deliberately not added (header 9-11).
- **Loans** are `BankAccount` rows of type `loan` (liability, `Domain.liability?`, `bank_account.rb:118`). Their balance is the account balance (reader 2). Repayment splits (`principal/interest/fees/escrow`) are **not** a ledger query: `Financing::LoanPayments#totals(from:, to:)` (`financing/loan_payments.rb:182`) aggregates `AuditEvent` rows of `RepaymentRecorder::SUBJECT`. `forecast_exclusion_ids` (163) feeds the cash-flow baseline.
- **Crypto / market data** (`market_data/portfolio.rb`): `net_worth_addition` (39-46) sums complete prices only, `round(2)`; prices cached in `Rails.cache` for 10 minutes plus `finance_market_prices` (section 12); there is no historical series, hence "today only" in `LedgerReport`.
- **Credit cards / liabilities** in `Fx::Portfolio`: `liability: account.liability?` flips the sign into `liabilities` (`valuation.rb:24-28`).

**Tests:** `ledger_report_test.rb:26-46` (crypto today only; fixed assets share/disposal), `fixed_assets/book_value_consistency_test.rb` (portfolio, register, report and metrics agree), `integration/finance_fixed_assets_test.rb:283`, `domain_contract_test.rb:114`, `reports/fact_provider_test.rb:128`, `market_data_test.rb`.

---

## 8. Income, expenses, category totals, cash flow

### 8.1 Calculators of "income / expenses / category totals" (VERIFIED)
| Calculator | File:line | Rows | Currency | Rounding |
| --- | --- | --- | --- | --- |
| `Snapshot#to_h` | `services/finance/snapshot.rb:20-72` | `live` + `included`, optional `[start,end]` and `account_id`; income via `income_kind`, expenses `-sum(expense_kind)` (refunds reduce), `monthly` by `BOOKING_MONTH` and kind, `categories` | reporting (LedgerValues) | per-row rounded, then summed |
| `LedgerReport` | `ledger_report.rb:21-60` | `Transaction.included` for user, date bounds; `by(dimension)`, `monthly`, `expense_by_category`, `income_by_category` | reporting | same |
| `SpendingBreakdown` | `spending_breakdown.rb:22-62` | `mix`, `monthly`, `trend`, `top_merchants` | reporting | same |
| `OverviewData#flow/#spending/#budget` | `overview_data.rb:20-79` | `live` + `included`, **one currency only** (`in_currency`), `BASIS_AMOUNT` | no conversion | cents `(x*100).round` |
| `Budget#status_on`, `Budget::Actuals`, `BudgetScopes#spending` | `models/finance/budget.rb:190,263,317`; `budget_scopes.rb:161` | `included.expense_kind` in the budget's scope and period window | planning currency (LedgerValues) | same |
| `BudgetEngine` | `services/finance/budget_engine.rb` (173 lines; `allocation_status` 25, `variance_analysis` 157...) | pure functions over supplied amounts (ASSUMPTION: no DB reads; I did not read the bodies) | n/a | n/a |
| `CategoriesController#load_page` | `controllers/finance/categories_controller.rb:575-585` | `live.included` income/expense by category, rolled up via `CategoryTree` | reporting | same |
| `Reports::FactProvider#transactions_facts` | `reports/fact_provider.rb:85-129` | row-level facts for the Studio engine (`packages/reporting/src/studio/engine.ts` groups them client-side) | reporting | minor units |
| `SmartCommand::ReadHandlers#total` | `smart_command/read_handlers.rb:56-78` | `TransactionFilter` over `included` | reporting | same |
| `BillieCommand::Handlers::AmountQuery` | `amount_query.rb:11-60` | `Transaction.included` + filters | reporting | same |
| `InsightChat#aggregate_data`, `#monthly_categories` | `insight_chat.rb:112-150` | `Snapshot` + own `monthly_categories` query | reporting | `decimal_string` |
| `Tax::Ledger` | `services/tax/ledger.rb:19-25` | `included` for a tax year, **only transactions in the calculation currency** (others listed as excluded, never converted) | single currency | n/a |
| `Report` / `ExcelReport` | `report.rb:17-91`, `excel_report.rb:10-250` | totals from `Snapshot`; rows from `Transaction.live` with **raw `transaction.amount`** per row (`report.rb:80`) | report currency for totals; per-row native | n/a |
| `ReconciliationReport#balance_checks` | `reconciliation_report.rb:139-169` | `Transaction.live` rows with a `statement_id`, **`sum(:amount)`** (raw recorded amount, not POSTED) per statement/day | none | n/a |
| Tauri `Ledger#report`, `totals`, `buildSnapshot` | `clients/universal/src/services/ledger.ts` ("report" ~2243), `packages/finance-core/src/snapshot.ts:18`, `spending.ts` | SQLite | book currency | minor integers |

### 8.2 Cash flow and forecasting (`services/finance/cash_flow_forecast.rb`, ~540 lines)
**Interface (VERIFIED):** `CashFlowForecast.new(user:, days: 30, income_adjustment: 0, expense_adjustment: 0, engine: nil, fx_snapshot: nil, excluded_income_ids: [], fold_expected_collections: false, receivables_analysis: nil)` (19); `.canonical(user:, days: 30)` (44) = `new(..., fold_expected_collections: true)`;
`#to_h(sync_balance: true)` (78); `#movements(scope:, currency:, account_ids:)` (69); `.multiple_units?(user, profile_currency, accounts:)` (56); `.linear_points` (48); `LIQUID_TYPES`, `ENGINES = prophet chronos linear` (6-8). `days` must be 1..90.

**Inputs (VERIFIED, 78-140):**
- Opening balance: with `sync_balance: true` the **persisted** `profile.current_balance` (95); with `false` `profile.displayed_balance(BalanceSync.summary)`; multi-currency (`multiple_units?`) -> `Fx::Portfolio#value(...)[:available_funds]` (97-100); single foreign-currency profile -> converted (102).
- History: `ledger.included.where(booked_on: (today-89)..today, recurring_rule_id: nil)`, minus baseline exclusions (`baseline`, 255; `Financing::LoanPayments#forecast_exclusion_ids`, 116); falls back to the 90 days ending at the latest entry when stale (118-130). Income/expenses via a **date-pinned** `LedgerValues(assumption_on: today, snapshot: sheet)` (87).
- Engines: linear (default fallback), `ProphetProjector` (`prophet_projector.rb`, 75 lines), Chronos (`BillieForecastClient`, external service). Recurring overlay (`recurring_projection` 276), expected receivable collections (`fold_expected_collections`, 328, from `Receivables::ExpectedCollectionsProvider.call`, `receivables/expected_collections_provider.rb:20`), learned daily bias (`apply_daily_bias`, 423).
- Output rounding: `linear_points` rounds to 2 places (`:49`).

**Consumers (VERIFIED by grep):** `ForecastController` (`forecast_controller.rb:4,12,31,49`, also `ForecastSnapshotter.capture!`), `ForecastScenariosController` (`:26`), `OverviewData#forecast` (97-98), `Ai::FinancialReads#forecast` (`financial_reads.rb:240-246`), `BillieCommand::Handlers::ForecastRun` (`forecast_run.rb:8`), `NextStepFacts` (`next_step_facts.rb:15`), `DemoStudio::Evaluator` (`evaluator.rb:55`).

**Related forecasting inputs (VERIFIED, files exist; bodies read only where noted):**
- `ForecastSnapshotter.capture!(user:, forecast:, balance_age_days:)` (`forecast_snapshotter.rb:15`) and `ForecastAssumptionBuilder.build!` (`forecast_assumption_builder.rb:11`): persist the forecast shown (section 13). `ForecastReconciliation.run/reconcile!` (`forecast_reconciliation.rb:36,57`; invoked only from `lib/tasks/finance_forecast_outcomes.rake:4`) compares snapshots with actuals using `LedgerValues(assumption_on:)` (128).
- `Receivables::ExpectedCollectionsProvider` -> `Receivables::Analysis`; `Receivables::Snapshotter.sweep!(user)` (`snapshotter.rb:12`) stores per-invoice predictions; called from page controllers (`receivables_controller.rb:39`, `client_api/v1/receivables_controller.rb:14`).
- `Financing::LoanPayments` (`loan_payments.rb`: `forecast_exclusion_ids` 163, `totals` 182, `scheduled_split` 109, `post_occurrence!` 120).
- `RecurringDetector`, `RecurringMatcher`, `RecurringSummary` (`recurring_summary.rb:49` converts per occurrence) feed the recurring overlay (ASSUMPTION on exact seams; only grepped).

**Tests:** `cash_flow_forecast_test.rb` (35+ tests, e.g. 10, 101-165, 188, 211), `cash_flow_forecast_history_queries_test.rb`, `forecast_engine_selection_test.rb`, `forecast_unification_test.rb`, `forecast_snapshotter_test.rb`, `forecast_assumption_builder_test.rb`, `forecast_reconciliation_test.rb`, `receivables/expected_collections_provider_test.rb`, `receivables/forecast_layer_test.rb`.

---

## 9. Financial reports

- **`Report` + `ExcelReport`** (`report.rb`, `excel_report.rb`): export for one dashboard period. Totals from `Snapshot` (29-31); balance from `BalanceSync` summary / `Fx::Portfolio#available_funds` when any account has a non-profile currency (`report.rb:38-43`) / `Profile#displayed_balance`; `AccountOverview` (arranges the summary). Sheets `overview accounts categories transactions` (`Report::SHEETS`). Controller `reports_controller.rb:19-24`. Tests: `excel_report_test.rb`, `integration/finance_report_export_test.rb`, `csv_export_format_test.rb`, `transaction_csv_test.rb`.
- **`LedgerReport`** (section 8.1) is the Reports page (`ledger_reports_controller.rb:14-19`, `dimensions_controller.rb:12`). The monthly trend there is 12 calendar months ending in the period's month (`:18-19`). Tests: `ledger_report_test.rb`.
- **`Accounting::Reports`** (`accounting/reports.rb`): `trial_balance(book, as_of:)` (11) and `general_ledger(book, ledger_account, from:, to:)` (35) read **`finance_journal_lines` only** (stored functional amounts fixed at posting time), rounding to `min(UNITS, 4)` (62). Controller `ledger_reports_controller.rb:72,80`. Only meaningful for business books (journal posting is scheduled only for `book_type: "business"` default books, `concerns/finance/journal_source.rb:14`). Tests: `integration/finance_business_accounting_reports_test.rb`, `multi_currency/accounting_poster_test.rb`, `automatic_posting_test.rb`.
- **`Reports::*` (Reports Studio / Reports 2.0, `services/finance/reports/`)**: `FactProvider` (`fact_provider.rb`, `POLICY_VERSION = "rails-facts/1"`, `to_h` 49) produces the `billie-report-facts/1` document; the grouping engine is TypeScript (`packages/reporting/src/studio/engine.ts`). `Studio` (feature flag), `Resolver`, `Period`, `Registry`, `Commentary`, `Learning`, `Sync` (definition sync, not figures), `DefinitionValidator`. Facts include: transactions (row-limit 50,000), month-end net worth via `LedgerReport#net_worth` (up to 120 months), per-account balances via `Fx::Portfolio`, budget lines via `Budget#status_on`, recurring monthly equivalents, exchange rates (audit list). Tests: `reports/fact_provider_test.rb` (parity with `packages/reporting/fixtures/parity/basic.json`), `integration/reports_studio_test.rb`.
- **Fixed-assets reports:** `FixedAssets::Portfolio` + `BookValue`; `integration/finance_fixed_assets_reports_accounting_test.rb`.
- **Tax pages:** `TaxPreparationController#load_tax_preparation` uses `Snapshot.new(user:).to_h` (`tax_preparation_controller.rb:127`) and `download_evidence` uses `LedgerValues#convert` per tax-review entry (116-122); `Tax::Ledger` (`services/tax/ledger.rb`) reads `included` for the tax year in the calculation currency only; `Tax::Calculator`, `Tax::Workpaper`, `Tax::Readiness`, `Tax::TransactionMapping` consume it (ASSUMPTION for the calculator internals, not read). Tax figures are therefore a *third* income/expense definition (single currency, confirmed mappings only).
- **Insights** (`InsightGenerator`, `InsightChat`, `InsightMetrics`, `ScheduledReview`, `CloudLearning`, `LearningOrchestrator`, `InsightPatterns`) all build on `Snapshot#to_h` (greps in section 8; `insight_generator.rb:155`, `scheduled_review.rb:23`, `cloud_learning.rb:59`, `learning_orchestrator.rb:215`, `insight_patterns.rb:32`). Generated text is stored in `finance_insights`, stale when `finance_data_changed_at` is newer (`base_controller.rb:202-210`).

---

## 10. Reconciliation (what each compares)

| Component | File:line | Compares | Money source |
| --- | --- | --- | --- |
| `ReconciliationReport` | `reconciliation_report.rb:13-189` | receipts vs bank rows (`amount_mismatches`), duplicate charges, missing receipts, refunds without purchase, transfers counted as spending, suspect income, **statement continuity** `balance_checks` (139) | raw `Transaction.amount` of statement rows; statement closing balances |
| `BalanceSync.reconciliation_evidence` | `balance_sync.rb:121` | latest statement balance vs ledger balance on that date | `POSTED` via `AccountFacts#evidence_balance` or `ledger_balances` |
| `ReceiptReconciler` | `receipt_reconciler.rb:19-391` (`process` 28, `confirm` 61, `link!` 316) | receipt <-> entry matches via `ReceiptMatcher`/`ReceiptValidator`; supersedes entries (`superseded_by_id`) | receipt fields vs entry amounts (a write path, see mutation inventory) |
| `Settlements::Reconciler` | `settlements/reconciler.rb:11-134` (`score` 70, `market` 121) | settlement bank rows vs pending purchases; suggests `Settlement` links | row amounts; market FX only for scoring |
| `Receivables::Reconciler` | `receivables/reconciler.rb:21-97` (`amounts_equal?` 69 with `AMOUNT_TOLERANCE`) | bank deposits vs open invoices | recorded amounts |
| `Financing::RepaymentReconciliation` | `financing/repayment_reconciliation.rb:13-119` | recorded loan repayment events vs bank rows; `reconciled?` = settlement allocation exists (33) | `AuditEvent` payloads + `SettlementAllocation` |
| `ForecastReconciliation` | section 8.2 | forecast snapshots vs actual flows | `LedgerValues(assumption_on:)` |
| `Accounting::AutomaticPosting#reconcile` | `accounting/automatic_posting.rb:36-54` | replays all source facts into the journal, reverses orphans | fingerprints (62) |

Tests: `receipt_reconciliation_test.rb`, `reconciliation_balance_checks_test.rb`, `reconciliation_report_scaling_test.rb`, `settlements` and `receivables/reconciler_test.rb`, `financing/repayment_reconciliation_test.rb`, `forecast_reconciliation_test.rb`.

---

## 11. Currency handling and rounding by layer (VERIFIED)

| Layer | Rounding / units |
| --- | --- |
| `Fx::Registry.fixed` | half-even to `UNITS[currency]` places (`registry.rb:17-18`) |
| `Fx::Valuation#convert` | each conversion rounded to target minor unit (`valuation.rb:11`); `position` totals rounded once from exact sums (`:33-35`); rates kept as 20-place decimal strings |
| `Fx::LedgerValues` | per-row conversion rounded; direct-SQL path only for amounts with no sub-minor-unit digits (`ledger_values.rb:71-74`), so both paths agree to the minor unit |
| `Amounts::Resolver` | `min(UNITS, 4)` places (`resolver.rb:159-161`); unknown codes 4 places |
| `FixedAssets::Portfolio`, `MarketData::Portfolio`, `CashFlowForecast.linear_points` | **`round(2)` regardless of currency** (`fixed_assets/portfolio.rb:58,91,130`; `market_data/portfolio.rb:45`; `cash_flow_forecast.rb:49`) |
| `OverviewData#cents`, `AccountTableData#cents` | `(amount * 100).round` -> cents, **always x100** (JPY, BHD wrong by construction) and `BigDecimal#round` is half-up (`overview_data.rb:147`, `account_table_data.rb:225`) |
| `Accounting::Poster` / `Reports` | `min(UNITS, 4)` places (`poster.rb:365`, `accounting/reports.rb:62`) |
| DB columns | transactions/accounts/profile `decimal(15,2)`; pockets `decimal(28,4)`; journal lines `decimal(28,4)` + rate `decimal(30,12)`; forecast snapshots `decimal(15,2)` (section 13) |
| Tauri / TS | integer minor units (`decimalToStorageCents`, `fxLedger.ts:23`); `packages/finance-core/src/money.ts` |
| `FactProvider` | decimals -> minor units with `exponent = UNITS[currency]` (`fact_provider.rb:47,81`) |
| FIE V2 (worktree) | `Finance::Calc` half-even at the currency minor unit (`calc.rb`; section 17) |

Currency source of truth for a *row*: `COALESCE(settled_currency, source_currency, statement.currency, bank_account.currency)` (`sql.rb:23`); The Ruby counterpart `Transaction#denominated_currency` (`models/finance/transaction.rb:39`) is `source_currency || statement.currency || bank_account.currency` and **omits `settled_currency`** (VERIFIED), unlike the SQL expression; it is the recorded-amount denomination used by `Amounts::Facts.for` (`amounts/facts.rb:13`) and `AutomaticPosting.transaction_facts` (`automatic_posting.rb:58`), where settlement currency comes from allocations instead.

---

## 12. Caching and memoization (all of it)

**`Rails.cache` (VERIFIED, grep of `app/` and `lib/`)** relevant to money:
| Key | Where | TTL | Invalidation |
| --- | --- | --- | --- |
| `["finance/prophet/v2", user.id, [currency, fx_sheet_id], today.iso8601, count(scope), max(updated_at)(scope), (+ "exclude-income", sha256(ids))]` | `cash_flow_forecast.rb:455-457` -> `prophet_projector.rb:33` (`Rails.cache.fetch`) | 12 hours | key changes when the baseline scope's count or `MAX(updated_at)`, the FX sheet id, the day, or the excluded income ids change. Not keyed on balance (the opening balance is added after), engine params, or `income_adjustment` (applied after, ASSUMPTION). `DataDeletion.clear_cached_forecasts` (`data_deletion.rb:57`) clears per user. |
| `market_data/price/<asset_id>/usd` | `market_data/store.rb:23-30` | 10 minutes | overwritten on sync; falls back to `finance_market_prices` row |
| `finance:insight_suggestion:<user_id>` | `insight_suggestion.rb:55` | `TTL` const | n/a (text suggestion) |
| `fixed-assets:idempotency:...` | `fixed_assets_controller.rb:408` | 1 day | idempotency guard, not a figure |
In Production `Rails.cache` is a Postgres-backed store (`lib/billie_postgres_cache_store.rb`; `base_controller.rb:191` notes "a query per page").

**Other (VERIFIED):** `BaseController::DRAFT_SWEEPS` (MemoryStore, draft sweeping only); `BillieQueryPipeline` pre-fills AR's **per-request** query cache (cleared after each request and on writes); `Cache-Control: no-store, private` for financial pages (`base_controller.rb:212`).
**Memoization inside calculators (VERIFIED):** `AccountFacts` `@groups/@summary/@observed/@statements/@evidence_dates/@native_sums`; `OverviewData` `@balances/@rows/@facts`; `NativeBalances` `@by_account`; `FixedAssets::Portfolio` `@assets/@metrics/@totals/@balances/@outstanding_debt`; `LedgerReport` `@net_worth`; `AccountTableData` `@facts/@overviews/@sheet/@prefs`; `CashFlowForecast` per-run ivars reset at the top of `to_h` (79). All die with the object/request.
**No persisted version stamp exists** except: `finance_data_changed_at` (max `updated_at` over transactions/statements/..., `base_controller.rb:202-205`; used only for insight staleness), `Ledger#touch` (`ledger.rb:683-686`, `Profile.touch_all` after writes), Fx snapshot ids (content hash), `ReportSnapshot.facts_digest`, `JournalEntry.source_fingerprint`.

---

## 13. Persisted derived data that already exists (what, when written, how it goes stale)

| Store | What | Written by / when | Recomputed? | Stale-ability (VERIFIED unless noted) |
| --- | --- | --- | --- | --- |
| `finance_profiles.current_balance`, `balance_source`, `balance_as_of` (`schema.rb:1990-1996`) | statement-derived (or manual) cash balance, profile currency | `BalanceSync.call` (`balance_sync.rb:21`) on every finance HTML page and after imports/statement edits; JSON overview path does not write | on each synced page view | Stale after any change that does not trigger a synced page (e.g. a dashboard-JSON-only session, ClientApi paths other than the two calling it, direct SQL). Read by `CashFlowForecast#to_h(sync_balance: true)` (`:95`) and `Snapshot#to_h` (`snapshot.rb:50-53`). Manual balances are never overwritten, so they age silently (`balance_as_of`). |
| `finance_profiles.cash_on_hand`, `cash_on_hand_on` | user-entered | profile edit | n/a | user data, read by Portfolio/OverviewData |
| `finance_bank_accounts.opening_balance`, `opening_balance_on`, `balance_snapshot`, `balance_pending`, `balance_source` | opening/confirmed balance | `Ledger#adjust_balance`, `AccountCapture`, account edit | n/a (inputs, not derived) | adjusting a balance changes every historical balance of that account when `opening_balance_on` is rewritten (`ledger.rb:327-329`) |
| `finance_currency_balances` (`Fx::Portfolio::Pocket`) | observed foreign-currency balance on a date | `FxController` (`fx_controller.rb:39`), migration | n/a | inputs; later postings accumulate on top (`native_balances.rb:110-115`) |
| `finance_account_currency_ledgers` | existence of a currency line per account (no amount) | `ensure!` (section 5) | never | cannot go stale numerically; can be missing for a currency with postings (a posting creates it via `Settlements::Recorder`; ASSUMPTION for other paths) |
| `finance_fx_snapshots` | immutable daily rate sheets (`payload` jsonb, `id` = content hash) | `Fx::Synchronizer` via `Store#save` (insert-only) | never rewritten; new revisions inserted | `latest(on:)` is not stable over time for the same date when a newer/different-provider sheet is inserted (`store.rb:52-55`); pins exist only in `History`/`Portfolio`/`ForecastSnapshot.fx_snapshot_id`/report `exchange_rates`. `finance_fx_sync_states` hold sync health. |
| `finance_forecast_snapshots` (+ `finance_forecast_assumptions`, `_outcomes`, `_feedbacks`) | full forecast as shown: `starting_balance`, `daily_income/expenses`, `points` jsonb, `assumptions` jsonb, `fx_snapshot_id`, `data_readiness` | `ForecastController` page view -> `ForecastSnapshotter.capture!` (`forecast_snapshotter.rb:15-20`): **`existing || create!` keyed by `(generated_on, days, requested_engine, adjustments)`**, so the first view of a day wins and is not refreshed that day | `ForecastReconciliation.run` (rake only) computes outcomes later | within-day stale by design; purpose is audit/accuracy tracking, not serving. `(generated_on, ...)` unique index at `schema.rb:1494+`. |
| `finance_receivable_prediction_snapshots` | per-invoice scored prediction (probabilities, expected collection, `features` jsonb) | `Receivables::Snapshotter.sweep!` from receivables pages and client API (`snapshotter.rb:12-24`); unique `(user, invoice, generated_on)`; "existing ones are returned, not regenerated" | per day | stale within a day after payments/edits; used by `ExpectedCollectionsProvider` (`:41-42` looks snapshot ids up per day) |
| `finance_report_snapshots` | **client-computed** report result jsonb (<= 4 MiB), `facts_digest`, `calculation_version`, `exchange_rates` | `ReportsStudioController#snapshots_create` (`reports_studio_controller.rb:135+`) on user request | never (immutable by design; deleted explicitly) | frozen at generation; the server stores what the client posts and validates only schema/size (`snapshots_create` checks `result["schema"] == "billie-report-result/1"`) |
| `finance_report_definitions`, `_exports`, `_signals` | definitions, export history | user | n/a | not figures |
| `finance_journal_entries`, `finance_journal_lines`, `finance_ledger_accounts` | double-entry journal: `functional_amount`, `native_amount`, `accounting_exchange_rate` per line, `source_fingerprint` | `Accounting::AutomaticPosting` via `after_commit :schedule_accounting_post` (`concerns/finance/journal_source.rb:9`) -> `AccountingPostJob` (`accounting_post_job.rb:8`), `StatementPostJob`, `ReconcileBookJob`, `PendingAccountingPost` retry when a rate is missing (`automatic_posting.rb:25-28`) | on each source change (fingerprint compare, reverse + repost, 98-110) and full replay on `reconcile` | **Only for business-type default books** (`journal_source.rb:14`); eventually consistent (async job); bulk/SQL writes bypass callbacks (the code comments say so, `automatic_posting.rb:40-41`); rate-missing posts wait in `finance_pending_accounting_posts` until a rate for `rate_on` exists. Reports read these amounts and ignore later rate/settlement edits by design. The journal is **not** used by any balance/net-worth reader above (ASSUMPTION based on grep: `Accounting::Reports` and Poster are the only readers of `JournalLine`). |
| `finance_market_prices` | latest crypto price per asset/currency, `stale` flag, `fetched_at` | `MarketData::Synchronizer` | on sync | read as fallback behind the 10-minute Rails.cache |
| `finance_insights` | stored AI insight content derived from `Snapshot` | `InsightGenerator` | on request/schedule | stale flag via `finance_data_changed_at` (`base_controller.rb:207-210`) |
| `finance_connected_accounts.current_balance` | bank-sync reported balance | `Finance::Connect` sync (ASSUMPTION) | on sync | not used by calculators above (ASSUMPTION) |
| `AuditEvent` rows | repayment splits (`RepaymentRecorder::SUBJECT`) are the **source** of `LoanPayments#totals` | `RepaymentRecorder` | n/a | the loan "paid" figures live in audit payloads, not in ledger rows |
| Tauri SQLite local DB | full local copy of ledger tables, with its own derived values | desktop app | n/a | separate replica; `clients/universal/src-tauri/migrations` |

---

## 14. Duplicated calculations (same figure, more than one code path) and whether tests tie them together

| # | Figure | Paths (file:line) | Known differences | Agreement test? |
| --- | --- | --- | --- | --- |
| D1 | **Account balance (primary currency)** | `BankAccount#balance` (`bank_account.rb:178`), `balances_for` (192), `AccountFacts`/`OverviewData#balances` (`overview_data.rb:104`), `BalanceSync.ledger_balances` (134), `AccountFacts#evidence_balance` (79), `NativeBalances#primary_amount` (97), Tauri `ledger.ts` | Statement-based accounts: only `OverviewData#balances` uses statement balance + later movement; `balances_for` and `balance` return opening + all postings (so loan/asset/forecast/AI callers see a different number for imported statement accounts, ASSUMPTION on practical impact). `balances_for` has no `profile_currency` fallback for undenominated rows (line 194) while `AccountFacts` applies it (62). | Partial: `account_facts_test.rb:185-260` (facts == `balance`/`ledger_balances`/`NativeBalances` queries), `overview_snapshot_balances_test.rb`. None between `balances_for` and `OverviewData#balances`. |
| D2 | **"Cash balance" / available funds** | (a) `Profile#displayed_balance` over `BalanceSync.summary` (`profile.rb:33`), (b) `Fx::Portfolio#value[:available_funds]` (`portfolio.rb:70-75`), (c) forecast opening balance (`cash_flow_forecast.rb:94-103`), (d) `Report#available_balance` (`report.rb:38-43`), (e) `ReadHandlers#balance` (`read_handlers.rb:81-100`), (f) `BillieCommand::BalanceQuery` (`balance_query.rb:13-17`), (g) `AccountTableData#consolidated[:liquid]`, (h) Tauri | Each re-implements the switch "single profile currency -> statement summary / manual balance; any foreign account -> Portfolio". Condition differs: `multiple_units?` (accounts with other currency **or any pocket**) vs `accounts.where.not(currency: profile.currency).exists?` (`report.rb:39`, `read_handlers.rb:84` also tests `base_currency != profile currency`). Portfolio override/cash-on-hand logic exists only in (b). | `forecast_unification_test.rb` ties forecast surfaces to `CashFlowForecast`; `integration/finance_currency_display_test.rb`, `finance_fx_test.rb` partially. No test ties (a) to (b). |
| D3 | **Net worth** | section 7 (8 implementations) | Components differ: Portfolio only (`net_worth_for`, `fx_position`); + fixed assets + crypto (`NetWorthQuery`, `LedgerReport`, `FactProvider`); + crypto only (`AccountTableData#consolidated`). Crypto: today-only in `LedgerReport`/`FactProvider`, always in `NetWorthQuery`. Fixed assets rounded `round(2)` regardless of currency. | `ledger_report_test.rb`, `domain_contract_test.rb:114` (accounts-only appendix scenario), `fact_provider_test.rb:128`, `finance_fixed_assets_test.rb:283`. No test asserts `NetWorthQuery == LedgerReport#net_worth == AccountTableData#consolidated` on one book. |
| D4 | **Income / expenses / category totals** | `Snapshot` (`snapshot.rb:20`), `LedgerReport` (`ledger_report.rb:21`), `SpendingBreakdown` (`spending_breakdown.rb:43`), `OverviewData` (`overview_data.rb:20,44`), `Budget::Actuals` (`budget.rb:263`), `CategoriesController#load_page` (`categories_controller.rb:575`), `SmartCommand::ReadHandlers#total` (`read_handlers.rb:56`), `AmountQuery` (`amount_query.rb:11`), `InsightChat#monthly_categories` (`insight_chat.rb:138`), `FactProvider` (+ TS engine), `Tax::Ledger`, Tauri `report`/`buildSnapshot` | Overview is per-currency without conversion; the rest convert to the reporting currency. Overview/Tax count only in-currency rows. Overview rounds to cents half-up; others per-row half-even. `Snapshot` and `LedgerReport` have independently written scope filters (`included` + dates). `OverviewData#budget` is a separate formula from `Budget#status_on`. | Strong for web <-> command <-> tool: `baie_tool_verification/overview_parity_test.rb`; `shared_fixture_parity_test.rb` (Rails `Snapshot` == TS `buildSnapshot` fixture `packages/finance-core/fixtures/expected/snapshot.json`); `domain_contract_test.rb:78+` (Appendix 2 scenario both stacks); `budget_platform_parity_test.rb`. Not covered: `SpendingBreakdown`/`CategoriesController`/`InsightChat#monthly_categories` vs `Snapshot` (ASSUMPTION: only indirectly via `spending_breakdown_test.rb`, `snapshot_test.rb`). |
| D5 | **FX conversion** | `Valuation#convert` is the single arithmetic, but **rate-sheet selection** differs: LedgerValues/History 7-day cutoff; Portfolio, `FixedAssets::Converter`, `AccountTableData`, `Report`, `MarketData::Valuation` (`Date.current`), `Ai::FinancialReads` no cutoff (section 3.6) | The same transaction can be valued (LedgerValues, nil after 7 stale days) or not (Portfolio, valued with a stale warning). Aggregation differs: `LedgerValues` rounds each row; `position` rounds only the total. | `fx/valuation_test.rb`, `fx/ledger_values_fast_path_test.rb`; none asserting equal selection across consumers. |
| D6 | **Amount basis / posted vs basis rules** | `Amounts::Sql` (SQL), `Amounts::Resolver` (Ruby), `packages/finance-core/src/amounts.ts`, `clients/universal/src/services/ledger.ts:2171-2190`; hand-written copies in `AccountFacts#build_sql` (`confirmed` predicate, line 149), `NativeBalances#posted_sums` (91), and `OverviewData.in_currency` (14) | The `confirmed` predicate is written out twice in raw SQL besides `POSTED_AMOUNT`. `liveSql` on the client omits `superseded_by_id` (`clients/universal/src/services/fxLedger.ts:20`; ASSUMPTION: the SQLite schema may not have that column). | `multi_currency/amount_resolution_contract_test.rb` + shared fixture `amount-resolution.json` (Resolver <-> TS). SQL forms vs Resolver: covered indirectly by `account_facts_test.rb`/`lifecycle_test.rb`. |
| D7 | **Statement continuity / reconciliation of balances** | `ReconciliationReport#balance_checks` (`:139`, raw `amount` sum) vs `BalanceSync.reconciliation_evidence` (POSTED sum, own-currency filter) | Different amount basis and currency filter for "ledger movement between statements" | `reconciliation_balance_checks_test.rb`, `reconciliation_evidence_batch_test.rb` (each against its own expectation). |
| D8 | **Forecast balance and series** | `CashFlowForecast` vs `OverviewData#forecast` (delegates) vs `Ai::FinancialReads#forecast` (delegates via `canonical`) vs `Finance::Forecasting::Extractor` (FIE worktree, re-implements baseline/opening balance) vs `Receivables::ForecastLayer` (separate scenario overlay) | Delegation keeps these equal; scoped (slice) forecasts use the linear engine only; Extractor documents intended deviations | `forecast_unification_test.rb`; FIE tests (worktree). |
| D9 | **Loan outstanding / paid** | balance = `balances_for` (`fixed_assets/portfolio.rb:73`, `loan_payments.rb:91`, `repayment_recorder.rb:65`); paid splits = `AuditEvent` (`loan_payments.rb:182`); schedule = `Financing::Amortization` etc. | three sources for "what is owed / paid" | `financing/*_test.rb` each. |
| D10 | **Persisted vs live cash balance** | `finance_profiles.current_balance` (written by `BalanceSync`) vs live `BalanceSync.summary` | `Snapshot#to_h` and `CashFlowForecast(sync_balance: true)` read the stored value; `ReadHandlers`, `Report`, FIE read the live summary | `balance_sync_test.rb` |
| D11 | **Which accounts are "cash"/liquid** | `LIQUID_TYPES` in `CashFlowForecast` (`:8`) vs lambda in `Fx::Portfolio` (`portfolio.rb:47`) vs `OverviewData#liquid?` (`overview_data.rb:160`) vs `BalanceSync` `kind == "cash"` (legacy column) | same list written four times; `BalanceSync` uses the legacy `kind` (`bank_account.rb:212` comment: "still read by balance summaries") | none |
| D12 | **Currency exponent / cents conversion** | `Registry::UNITS` (everywhere) vs `cents(x) = (x*100).round` (`overview_data.rb:147`, `account_table_data.rb:225`) vs `round(2)` literals (section 11) | JPY/BHD wrong in the cents paths; 2-place literals in assets/crypto/forecast | none found |

---

## 15. BAIE financial reads: what money the AI sees and from which calculator

**Wiring (VERIFIED):** `Ai::Tools#initialize` builds `FinancialReads.new(user)` (`ai/tools.rb:65`). `Ai::Tools#call` (`tools.rb:89-125`) dispatches: `SUMMARY_TOOL` (`billie_financial_summary`) -> `Finance::InsightChat.aggregate_for(user)` (`tools.rb:95`); names in `FinancialReads::TOOLS` -> `FinancialReads#call` (101-106, response always wrapped `{data:, note: "Computed by BillieWeather..."}`, `financial_reads.rb:86`); SmartCommand manifest actions run through `SmartCommand::Executor` (`finance.balance`, `finance.spending`, `finance.income`, ... `tools.rb:30`, `read_handlers.rb:9`). Contract registry: `config/baie/tool_contracts.json` + `services/baie/tool_contracts.rb` (`READS` hash at ~34-65; `delegated:` names the service whose hash is passed through; verified by a contract test).

| Tool | Handler | Calculator behind the figure |
| --- | --- | --- |
| `billie_financial_summary` | `InsightChat#aggregate_data` (`insight_chat.rb:112-136`) | `Snapshot#to_h` (all-time, reporting currency, LedgerValues) + own `monthly_categories` (138) |
| `billie_fx_rate`, `billie_fx_convert` | `financial_reads.rb:153-164` | `Fx::History#convert` (7-day cutoff, optional `snapshot_id` pin) |
| `billie_fx_status` | `:233` | `Fx::Preferences#status` |
| `billie_fx_position` | `:166-171` | `Fx::Portfolio#value(show_change: true)`: no fixed assets/crypto |
| `billie_account_currencies` | `:175-208` | `Amounts::NativeBalances` + `Valuation#position` + `MarketData::Portfolio` rows |
| `billie_transaction_amounts` | `:210-231` | `Transaction#resolved_amounts` / `Amounts::Facts` + `Amounts::Display` (20 most recent rows) |
| `billie_forecast` | `:240-247` | `CashFlowForecast.canonical(...).to_h(sync_balance: false)` (live summary, not stored profile balance) |
| `billie_budgets` | `:249-257` | `Budget#status_on` (`@today`, default book month start) |
| `billie_recurring` | `:259-269` | `RecurringRule#upcoming` templates |
| `billie_audit`, `billie_inbox`, `billie_reconcile` | `:271-288` | counts; `ReconciliationReport#discrepancies` sizes |
| `billie_project_report` | `:290-305` | `LedgerReport#by("project")` |
| `billie_tax_records` | `:307-314` | counts of flagged `included` rows |
| `billie_receivables_risk` | (further down the file) | `Receivables::Analysis` (ASSUMPTION; not read) |
| `finance.balance` (SmartCommand) | `read_handlers.rb:81-100` | D2 switch: `Fx::Portfolio` (multi-currency) else `BalanceSync.summary` + `displayed_balance` |
| `finance.spending/income` | `read_handlers.rb:56-78` | `LedgerValues#sum` |
| Billie Command handlers (via `Ai::CommandTools`) | `billie_command/handlers/*` | `net_worth_query` (section 7), `balance_query`, `account_query` (`balances_for`), `amount_query`, `forecast_run`, `fixed_asset_query`, `fixed_asset_depreciation_query`, `budget_query`... |
| Ask Billie page context | `ask_billie_page_context.rb:107-141` | raw stored fields of the page object (transaction amount, budget amount, crypto rows `MarketData::Portfolio#rows` line 124) |

**Observations (VERIFIED):** every figure is computed per call (no cache); the five calculators behind tools are `Snapshot`, `Fx::Portfolio`, `NativeBalances`, `CashFlowForecast`, `LedgerReport`; the AI "net worth" via `billie_fx_position` excludes fixed assets and crypto while the Billie Command net worth includes them (D3). The tool descriptions state each tool's units (`tool_contracts.rb` `units:`). In worktree `fie-v2-baie` the planner/NumericGuard (`Ai::Analysis`, `Ai::NumericGuard`, `Ai::Evidence`) sit on top and re-verify numbers against tool results (section 17). Tests: `test/integration/baie_tool_verification/*`, `test/services/ai/*` (e.g. `project_report_tool_test.rb`), `assistant_safety_test.rb`.

---

## 16. Dependency graph (calculators -> consumers)

```mermaid
flowchart LR
  subgraph Rows["Authoritative rows"]
    T[finance_transactions] --- S[finance_statements]
    BA[finance_bank_accounts] --- CB[finance_currency_balances]
    SA[settlement allocations]
    FXS[finance_fx_snapshots]
    P[finance_profiles]
    FA[fixed assets, crypto holdings, loans, audit events]
  end
  T --> SQLB[Amounts::Sql BASIS/POSTED]
  SA --> RES[Amounts::Resolver/Facts/Display]
  SQLB --> AF[AccountFacts]
  S --> BS[BalanceSync.summary]
  BS --> AF
  BS -->|write-through| P
  AF --> OD[OverviewData#balances]
  AF --> NB[Amounts::NativeBalances]
  CB --> NB
  CB --> PORT
  OD --> PORT[Fx::Portfolio]
  FXS --> STORE[Fx::Store] --> VAL[Fx::Valuation]
  VAL --> PORT
  SQLB --> LV[Fx::LedgerValues]
  VAL --> LV
  T --> BFOR[BankAccount.balance / balances_for]
  LV --> SNAP[Snapshot]
  LV --> LR[LedgerReport]
  LV --> SB[SpendingBreakdown]
  LV --> BUD[Budget status / BudgetScopes]
  LV --> CFF[CashFlowForecast]
  PORT --> CFF
  BS --> CFF
  PORT --> NWQ[net_worth_for]
  FA --> FAP[FixedAssets::Portfolio / MarketData::Portfolio]
  BFOR --> FAP
  PORT --> LR
  FAP --> LR
  LR --> FP[Reports::FactProvider]
  NWQ & FAP --> NWC[BillieCommand NetWorthQuery]
  PORT --> ATD[AccountTableData]
  OD --> ATD
  NB --> ATD
  OD --> DASH[DashboardController JSON sections]
  CFF --> DASH
  SNAP --> REP[Report / ExcelReport] & INS[Insights / InsightChat] & TAXP[Tax preparation page]
  BS --> REP
  CFF --> FSNAP[(forecast_snapshots)]
  SNAP & NB & PORT & CFF & LR & BUD --> AIR[Ai::FinancialReads / Tools / SmartCommand]
  FP --> STUDIO[Reports Studio TS engine] --> RSNAP[(report_snapshots)]
  T --> POST[Accounting::AutomaticPosting] --> J[(journal_entries/lines)] --> ACCR[Accounting::Reports]
  T --> RECON[ReconciliationReport etc.]
```

Per-consumer shortcut (VERIFIED from greps in sections 1-9): HTML finance pages -> `BalanceSync.call` (every request) -> Profile write-through; Accounts page -> `AccountTableData` -> `AccountFacts` + `OverviewData` + `NativeBalances` + `Portfolio`; Overview page -> JSON sections -> `OverviewData`; Reports page -> `LedgerReport`; Forecast page -> `CashFlowForecast` -> `ForecastSnapshotter`; Budgets -> `Budget#status_on`.

---

## 17. FIE V2 campaign worktrees (read-only peek)

Worktrees: `/Users/helloworld/Documents/Develop/BillieWeather-fie-v2`, `-fie-v2-forecast`, `-fie-v2-baie`, `-fie-v2-eval` (branches `fie-v2`, `fie-v2-forecast`, `fie-v2-baie`, `fie-v2-eval`). All are clean (no uncommitted changes at the time of reading). They branched from `2ca0ff16`, which is **older than current `main`** (`git diff main..HEAD` therefore shows many unrelated files; use `main...HEAD` for their own work). I did not edit anything there.

- **`fie-v2`** (`git log main..HEAD`: `bde9fda5`, `65ca2286`, `f1d54b44`, `77e4e9d0`, ... `e3c32518`, `2475db0b`). Own files: `app/services/finance/calc.rb`, `calc/rng.rb` (`Finance::Calc`, version `"fie-calc/1"`, half-even money at the currency minor unit via `Fx::Registry::UNITS`, `calc.rb:23`), `forecasting.rb`, `forecasting/series.rb` (`fie.series/1`), `forecasting/result.rb` (`fie.forecast/1`), `ai/evidence.rb` (`fie.evidence/1`). **Depends on:** `Fx::Registry::UNITS` and `Fx::Registry.decimal/fixed` only (VERIFIED by grep of `calc.rb`); pure functions, no DB.
- **`fie-v2-forecast`** adds `forecasting/{extractor,side_model,flow_model,periodic,thin_flow,monte_carlo,simulation,mean_engine,trends,scenario,backtest,scoring,reads}.rb`. **`Forecasting::Extractor` is a second implementation of the cash-flow inputs** (VERIFIED, `extractor.rb:3-17, 241-297`): it selects "the same evidence as Finance::CashFlowForecast" and depends on `CashFlowForecast::LIQUID_TYPES` (17), `CashFlowForecast.multiple_units?` (243, 293), `BalanceSync.summary` (241, 297), `Fx::Portfolio#value` (244), `Fx::Preferences`, `Fx::Store#latest`, `Fx::Valuation`, `Fx::LedgerValues(assumption_on:)` (77), `Amounts::Sql.basis_amount/currency` (93), `Domain::INCOME_KINDS/EXPENSE_KINDS`. It never calls `BalanceSync.call`. It states deliberate deviations (overdue occurrences at `as_of + 1`, no scenario factors, estimate ranges kept).
- **`fie-v2-baie`** (merges forecast): adds `ai/analysis.rb`, `ai/numeric_guard.rb`, `ai/route_policy.rb`, `ai/financial_context.rb`, `ai/knowledge.rb`, `ai/evidence.rb`, edits `ai/financial_reads.rb` (adds `Finance::Forecasting::Reads` at `financial_reads.rb:285`, `FORECAST_DAYS`), `ai/tools.rb`, `baie/tool_contracts.rb`, `config/baie/tool_contracts.json`, `ask_billie.rb`, and `NumericGuard` calls in `insight_chat.rb`, `insight_generator.rb`, `fixed_assets/insights.rb`, `receivables/explainer.rb`, `reports/commentary.rb`. **Depends on** every calculator the AI already reads (section 15), plus `Forecasting::Reads` over the new engines; `Ai::Analysis` plans calls to existing read tools (ASSUMPTION on exact wiring; read only the grep hits).
- **`fie-v2-eval`**: evaluation suites (`Baie::Eval::*`), merges baie. ASSUMPTION: no production calculators changed (not diffed in detail).
- **Overlap to watch (facts):** (1) `Extractor` duplicates the opening-balance and baseline selection of `CashFlowForecast` (D8); (2) `Calc` introduces a **third half-even money standard** alongside `Fx::Registry.fixed`; (3) `calc.rb` changes nothing in `AccountFacts`/`LedgerValues`/`Portfolio` on those branches (the `main...HEAD` list contains no file from sections 1-6).

---

## 18. Reusable interfaces a future engine could sit behind (facts only)

These already have narrow, user-scoped, side-effect-free signatures (or accept injected shared state):

| Interface | Signature | Notes |
| --- | --- | --- |
| `Finance::AccountFacts` | `new(user:, today:, profile_currency:, accounts: nil)` -> readers (section 1) | already the "one pass" abstraction; accepts being injected into `OverviewData`, `Portfolio`, `NativeBalances`, `BalanceSync.reconciliation_evidence`; exposes `sql` for pipelined pre-fetch |
| `Finance::Fx::Portfolio#value` | `(to:, account_id: nil, snapshot_id: nil, show_change: false, snapshot: nil)` | takes an FX pin (`snapshot`/`snapshot_id`) and `on:` date; returns rows + totals + completeness + missing counts |
| `Finance::Fx::LedgerValues` | `new(currency:, assumption_on:, snapshot:)`; `grouped(scope, *keys)`, `sum`, `convert`, `missing_ids`, `evidence` | takes any `Transaction` relation; already has a SQL fast path partition |
| `Finance::Fx::Store#latest/latest_many/latest_scope` | `(on:, id: nil)` | content-addressed sheets (`Snapshot#id`) are pinnable |
| `Finance::Fx::Valuation` | `convert`, `position`, `change` | pure given a snapshot |
| `Finance::Amounts::Sql` | `BASIS_AMOUNT`, `POSTED_AMOUNT`, `currency(fallback)` | the shared SQL vocabulary; `Resolver` is the pure per-row reference implementation |
| `Finance::Amounts::NativeBalances` | `new(user:, as_of:, account_ids:, facts:, accounts:)` | already date-parameterised and fact-injectable |
| `Finance::BalanceSync.summary` | `(user:, as_of:, currency:, accounts:, statements:)` | read-only, as-of capable; `call` is the only writer |
| `Finance::Snapshot#to_h` | `new(user:, start_date:, end_date:, account_id:)` | shared by reports, insights, tax page, exports, AI summary |
| `Finance::LedgerReport` | `new(user:, start_date:, end_date:)`; `by`, `monthly`, `net_worth` | |
| `Finance::CashFlowForecast` | `.canonical(user:, days:)`, `#to_h(sync_balance:)`, `#movements` | the declared "one forecasting method" (`forecast_unification_test.rb` header) |
| `Finance::OverviewData` | `new(...)`; one public method per section | each section already an independently loadable unit |
| `Ai::FinancialReads#call(name, arguments)` + `config/baie/tool_contracts.json` | named, schema-validated read tools with declared units and `delegated:` service | already a contract layer between calculators and the AI |
| `BillieQueryPipeline.warm(*relations_or_sql)` | `lib/billie_query_pipeline.rb` | batches independent SELECTs into one round trip, fills the per-request query cache |
| `Finance::Fx::Preferences#read[:base_currency]` | | single source of the reporting currency |
| Fingerprint/idempotency precedents | `AutomaticPosting.fingerprint(source)` (`automatic_posting.rb:62`), `Fx::Snapshot#id`, `ReportSnapshot.facts_digest`, `ForecastSnapshot` unique index | existing content-hash and idempotent-key patterns in the codebase |
| Mutation chokepoints (from the mutation inventory) | `Finance::Ledger` (`locked do`, `touch`, `AuditEvent`), `User#with_lock`, model `after_commit :schedule_accounting_post`, `BalanceSync.call` | where a write currently signals "something changed" (only `Profile.touch_all` and the journal job exist) |

---

## 19. Open questions for the design owner (not answered here)

1. Which of D1-D3 are intended differences versus drift (e.g. `balances_for` vs `OverviewData#balances` for statement accounts; AI net worth excluding assets/crypto)? Code comments describe intent for crypto/fixed assets (`ledger_report.rb:62-64`, `fixed_assets/portfolio.rb:9-11`) but not for the AI path.
2. Is the stored `finance_profiles.current_balance` still a required contract (forecast and `Snapshot` read it) or only a cache of the summary?
3. The journal (`finance_journal_*`) exists only for business books and no read path above uses it for balances; confirm it is out of scope.
4. The Tauri client and `packages/*` hold parallel implementations (amount resolution, FX, snapshot, net worth, reports). Parity is enforced by shared fixtures (`packages/finance-core/fixtures/**`, `packages/reporting/fixtures/parity`) for `Snapshot`, `Resolver`, `FactProvider`; there is none for balances/net worth beyond the Appendix 2 scenario.
5. FIE V2 branches predate `main`'s performance campaign (`AccountFacts`, `BillieQueryPipeline` already on `main`); their `Extractor` will need to meet `main` (see `CROSS_CAMPAIGN_COORDINATION.md`).
