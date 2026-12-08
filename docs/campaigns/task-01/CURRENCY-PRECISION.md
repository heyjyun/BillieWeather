# Currency precision audit and 3-decimal foundations (Task 01, workstream H)

Status: audit and proposal only. Nothing is activated and no stored value or user-visible figure changes. Owner decision D5
(activate 3-decimal currencies) is NOT taken. Author: session `claude-eeacfe1b-cur`, 2026-12-08.
Legend: VERIFIED = I read the code (or ran it); ASSUMPTION = not re-read or not executable here.

Code that goes with this document:
- `app/services/finance/money_units.rb` (`Finance::MoneyUnits`), tests in `test/services/finance/money_units_test.rb`.
- `test/services/finance/currency_precision_characterization_test.rb` pins today's behavior (findings F1 to F9 below).
- `test/fixtures/files/finance/money_units.json`: cases generated from the module (section 6).

## 1. Summary

1. VERIFIED: the whole stack uses one convention, "storage cents": every amount that crosses a JSON/SQLite edge is the
   decimal times 100, whatever the currency. 1000 JPY travels as 100000, and the client divides by 100 and lets `Intl`
   format with the currency's own digits (`overview/Overview.tsx:409`, `accounts/AccountTable.tsx:58`, `packages/finance-core/src/universal/currency.ts:1-5`).
   So JPY is NOT wrong by construction (this corrects FINANCIAL-CALCULATION-INVENTORY section 11, which says "JPY, BHD wrong by
   construction"). The convention only breaks for currencies with more than 2 decimals.
2. VERIFIED: 3-decimal currencies (BHD, IQD, JOD, KWD, LYD, OMR, TND) and 4-decimal ones (CLF, UYW) are accepted as account
   currencies (`Fx::Registry::UNITS` is the inclusion list) but their extra digits cannot be stored: `finance_transactions.amount`
   is `numeric(15,2)`. The ledger refuses them, the DB would round them silently on any path that skips validation.
3. VERIFIED: the one place where a third decimal is already stored and then destroyed is `settled_amount`/`fee_amount`
   (`numeric(28,4)`, validated to `min(places, 4)`), read through `OverviewData#cents` (`overview_data.rb:54`): 1.234 KWD
   settled reaches the dashboard as 123 cents (F1, live for KWD/BHD settlements).
4. VERIFIED: two rounding modes meet: half-even (`Fx::Registry.fixed`, conversions and totals) and half-up
   (`BigDecimal#round`, used by fixed assets, forecast, JSON cents, Billie text, tax). They differ on exact halves, for USD too (F6).

## 2. Currency facts (VERIFIED)

- `Fx::Registry::UNITS` = `schema/currencies.json` iso (165 codes) + market (CNH) + historical (BGN, HRK). Exponents other
  than 2: 0 for BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF; 3 for BHD IQD JOD KWD LYD OMR TND; 4 for CLF UYW.
  No crypto code is in the table; crypto holdings carry their own quantity precision (not audited here, ASSUMPTION: `crypto_holdings` columns are separate from `UNITS`).
- Selectable and enterable today: `Registry::SELECTABLE` (iso + market) for accounts, `UNITS.keys` for most model validations (`bank_account.rb:32`, `transaction.rb:87`).
  So JPY, KRW, BHD, KWD and the rest are enterable now. "Enterable" below means a person can create an account in it.
- Columns (db/schema.rb, VERIFIED): transactions.amount, bank_accounts.opening_balance/credit_limit, budgets, fixed-asset
  amounts, receivables, forecast snapshots, `finance_profiles.current_balance`: `numeric(15,2)`. `settled_amount`,
  `fee_amount`, journal line amounts, currency pockets: `numeric(28,4)`. Rates: `decimal(30,12)` (journal), `(30,10)` market price. SQLite client: `amount_cents` integer, "fixed scale 2" (`src-tauri/migrations/0004_universal_import.sql:26`).

## 3. Audit table

Columns: where; what; wrong for; affects (S stored, D displayed, W wire); defect today? "Live" = a currently enterable currency
gets a wrong or lossy result. Test = the characterization test that pins it.

| # | file:line | What it does | Wrong for | Affects | Status |
| --- | --- | --- | --- | --- | --- |
| F1 | `app/services/finance/overview_data.rb:147` (used at 25,34,41,47,54,67,78,99); `account_table_data.rb:225` (used 59,62,75,145) | `(amount.to_d * 100).round.to_i`: scale-2 cents for every currency, half-up | 3-dec (>2 places lost); >3. Fine for 0-dec because the client divides by 100 | W (D on client). Not S | Latent for ledger amounts (cannot hold a 3rd decimal). **Live for KWD/BHD `settled_amount`** (`overview_data.rb:54`: `cents(r.settled_amount || r.amount)`, 4-place column) |
| F2 | `app/services/finance/ledger.rb:371` (`money!`); `models/finance/domain.rb:177` (`entry_problems`) | `amount != amount.round(2)` then `amount_precision` | 3-dec: every third digit refused; 0-dec: accepted here (1.50 JPY passes), refused later at `ledger.rb:394` | S (refuses) | Latent for 3-dec (user cannot enter 1.234 KWD: by design today). JPY fraction is caught by `validate!` |
| F2b | `ledger.rb:394`, `ledger.rb:498-499` | Per-currency `round(UNITS)` for entry and transfer fee/received | 3-dec: unreachable because F2 refused first; 4-dec same | S | Correct for 0/2; latent otherwise. Note F2 and F2b disagree for 3-dec (2b would allow 3 places) |
| F3 | `models/finance/bank_account.rb:43-46` | opening_balance must equal `round([2, places].min)` | 3-dec capped at 2 (consistent with the column). KWD 1.250 accepted, 1.234 and BHD 0.125 refused. No asymmetry between KWD and BHD (both 3 places): the "asymmetry" in the brief is not true; 0.125 and 1.250 differ only in being 2-place or 3-place values | S | Latent. Correct for JPY (places 0) |
| F4 | `models/finance/transaction.rb:249` (`amount_has_cent_precision`); `profile.rb:42,49`; `credit_facility_profile.rb:50`; `receivable_invoices_controller.rb:65`; `client_api/v1/finance_controller.rb:130,289`; `billie_command/values.rb:32,100`; `finance/billie_forecast_client.rb:134` | Model/controller validators and text helpers use fixed 2 places | 0-dec: JPY 100.50 passes the model validator; 3-dec refused | S | Latent (JPY fraction caught by the ledger; direct model writes are not used by UI paths, ASSUMPTION) |
| F5 | `services/finance/import_plan.rb:71`; `bulk_insert.rb:31`; `official_account_sync/dataset.rb:86` | `insert_all!` skips every validator; PostgreSQL rounds to scale 2 half away from zero | 3-dec, 4-dec, and JPY fractions pass unchecked | S | **Latent, silent data change** if a parser ever emits 3 decimals (e.g. a KWD CSV). The TS commit plan blocks it on-device (`currency_not_storable`, `universal.test.ts:204`); the Rails import path was not traced to its parser (ASSUMPTION). Pinned in test |
| F6 | `fixed_assets/{portfolio.rb:58,91,112,130,161,191; metrics.rb:123,133; values.rb:77; book_value.rb:86; accounting/engine.rb:250-271,349-371}`, `helpers/fixed_assets_helper.rb:71,93,104`, `cash_flow_forecast.rb:51,158,212-213,430,502-508`, `forecast_patterns.rb:114`, `forecast_reconciliation.rb:92-131`, `budget_history.rb:22,54`, `budget_engine.rb:140-161`, `tax/money.rb:22`, `budget_set.rb:40` | `BigDecimal#round(2)` (half-up) regardless of currency | JPY/KRW: fractional yen carried then displayed at 0 places (display sums need not add up). 3-dec: third decimal lost. Mode differs from `Registry.fixed` (half-even): 500.005 gives 500.01 here and 500.00 there | S for forecast snapshots (15,2); D elsewhere | **Live, cosmetic, JPY/KRW**: e.g. a JPY asset's monthly depreciation 83.33 is shown as 83, so 12 displayed rows do not add to the displayed total (`engine.rb:250-262`, `asset_money` precision 0). Half-up vs half-even is live for USD at exact halves (pinned) |
| F7 | `billie_response.rb:165`, `insight_generator.rb:343`, `budget_drafts.rb:495`, `receivable_invoices_controller.rb:65`, `billie_command/values.rb:100`, `credit_facility_profile.rb:50` | Money text with exactly 2 decimals ("1000.00") | JPY text shows .00; 3-dec drops the third digit | W / D (text, AI context) | JPY: cosmetic; 3-dec: latent |
| F8 | `models/finance/budget.rb:69-73` (`unit_amount`); `budget_template.rb:154-157,190`; `budgets_controller.rb:185,25`; `receipt.rb:118`; `receipt_reconciler.rb:280,293`; `next_step_facts.rb:27`; `legacy_write.rb:48`; `client_plan.rb:41` | `x * 100`, `/ 100`, `.to_i`: scale-2 cents (JSON "minor") | Consistent with F1; `unit_amount` uses `min(2, places)` so JPY steps by 1 and others by 0.01. Truncating `.to_i` is safe only because inputs are 2-place decimals | W | Latent for 3-dec. NOTE the name `amountMinor`/`*_minor` here means scale-2 cents, not ISO minor units; the wire is ambiguous (section 4.4) |
| F9 | `finance/receipt_parser.rb:74,88,97-103`; `receipt_validator.rb:30`; `merchant_identity.rb:72` | Parse amounts into 2-place minor ("cents") with `*100` | 0-dec: a receipt "1,000" is read as 1000.00 (right); 3-dec: a 3-digit fraction is not representable (ASSUMPTION about the exact refusal behavior: not executed) | W/S | Latent. OCR owner decision OD-1 (KRW/BHD/KWD) is the upstream gate |
| F10 | `fx/valuation.rb:11,34-50`; `fx/ledger_values.rb:71-73`; `amounts/display.rb:11-33`; `amounts/resolver.rb:159-161`; `fx/portfolio.rb:13` | `Registry.fixed(value, UNITS[currency])` half-even per row and per aggregate; resolver caps at `min(UNITS, 4)` | None found. This is the reference behavior | D/W | Correct. `ledger_values.rb:73` direct SQL path uses `ROUND(x, places)` (PG half away from zero) only as an equality test (no value is rounded), so it agrees |
| F11 | `fx/settlement.rb`-side: `models/finance/settlement.rb:33-35` | settled/fee amount must be exact at `min(places, 4)` | none; the only 3-dec-capable stored path | S | Correct; it is the source of the F1 live case |
| F12 | `helpers/finance_helper.rb:13-15` (`finance_money`) | `number_to_currency(precision: UNITS[currency])` | none | D | Correct (JPY 0, KWD 3 digits) |
| F13 | Client (read-only): `packages/finance-core/src/money.ts` (`decimalToCents`, `centsToDecimalString`, `formatMoney`: 2 places, `$`) | scale-2 cents helpers; `formatMoney` prints 2 decimals and `¥` for JPY | JPY shown as `¥1000.00`; 3-dec truncated | D | Live cosmetic for JPY wherever `formatMoney` is used (EntryForm, SpendingCharts); the `Intl` paths elsewhere are correct (ASSUMPTION: which screens use which was not mapped) |
| F14 | Client: `packages/finance-core/src/universal/currency.ts` (`currencyExponent`, `decimalToMinor`, `toStorageCents`, `minorToDecimalString`) | Exact exponent-aware parsing; `toStorageCents` returns null when scale 2 cannot hold the value | none; this is the right foundation | S | Correct; unknown code defaults to 2 (`currencyExponent`) |
| F15 | Client: `accounts/localBackend.ts:28` (`dec = minor/100 .toFixed(2)`), `accounts/AccountAssistant.tsx:322,718,744,890,945`, `accounts/AccountsPage.tsx:88,351`, `accounts/assistantModel.ts:140,146,320`, `pages/Accounts.tsx:76-78,156,184`, `pages/BudgetPlanPanel.tsx:82`, `pages/Budgets.tsx:30`, `commands/quickEntry.ts:152`, `commands/desktopController.ts:73`, `components/BudgetDraftWorkspace.tsx:237`, `components/NextStep.tsx:71`, `components/tax/common.tsx:21` | hard-coded `*100`, `/100`, `toFixed(2)`, `.padEnd(2)` | JPY: input drafts show "1000.00" (accepted: equal to a whole value); 3-dec: third digit dropped or rejected | S/D | JPY cosmetic; 3-dec latent. Survey only; not exhaustively executed |
| F16 | Client: `components/ImportPreview.tsx:24-28`, `LocalBusinessAccounting.tsx:33`, `ocr/ShadowSafetyPanel.tsx:14` | Exponent-aware (`10 ** exponent`), but ImportPreview converts to cents only when `exponent <= 2` | none for 0/2; 3-dec shown via `minorToDecimalString` fallback | D | Correct |

Items from the inventory that I did not re-read: `MarketData::Portfolio` (`round(2)`), `Accounting::Poster`/`Reports` (`min(UNITS,4)`), `FactProvider` (minor units by `UNITS`), the FIE V2 worktree (`Finance::Calc`). Paths in the inventory did not exist at the cited locations in this checkout; treat them as ASSUMPTION.

### Reproductions

- F1 (live, KWD settled amount): a transaction with `settled_currency: "KWD"`, `settled_amount: 1.234` (valid per `settlement.rb:33`)
  appears in `OverviewData` recent rows as `amount: 123` (the client shows 1.230). `Finance::OverviewData.allocate.send(:cents, BigDecimal("1.234"))` returns 123.
  Minimal fix: carry `settled_amount` as an `{minor, exponent}` pair (section 4.4); until D5, send the 4-place decimal string for settled amounts.
- F6 (live, JPY): a JPY asset valued 1,000,000 with 12-month straight-line depreciation produces 83333.33 per month (`engine.rb:250`); the page is expected to show `JPY 83,333` twelve times (ASSUMPTION: arithmetic from the code, not rendered) against a displayed total of `JPY 1,000,000`. Minimal fix: round each period at `Registry::UNITS[currency]` with the remainder in the last period (the engine already puts the remainder in the last row, `engine.rb:250`, so only the rounding places change). Not applied.
- F6 half-even vs half-up (live, USD): see the pinned assertions (`BigDecimal("500.005").round(2) == 500.01` vs `Registry.fixed(...) == "500.00"`).
- F5 (latent): `Transaction.insert_all!([{..., amount: BigDecimal("1.234"), entry_origin: "manual"}])` stores 1.23; 1.235 stores 1.24 (PostgreSQL half away from zero).

## 4. Proposed canonical rules

### 4.1 Internal precision
- Keep exact decimals (BigDecimal/Rational) in memory; never Float. Store at the currency's exponent or finer; compute at exact precision; round only at a named boundary.
- Ledger amounts: widen to `numeric(19,4)` (holds 4-dec CLF/UYW; all current 3-dec currencies) in stage 3. Rates stay `(30,12)`.
- Exponent source of truth: `Finance::Fx::Registry::UNITS`, exposed through `Finance::MoneyUnits.places`. Unknown codes raise (no silent 2): the same module offers `default:` for callers that must tolerate it, and the TS `currencyExponent` default of 2 should be reviewed in stage 4.

### 4.2 Rounding mode per boundary (all half-even unless stated)
| Boundary | Rule |
| --- | --- |
| Entry validation | Never round user input: refuse digits beyond the currency's places (`representable?`). |
| Per-row conversion (FX) | Round each converted row to the target currency's places, as `Valuation#convert` does today. |
| Aggregation | Sum exact values, round once at the reporting boundary (`Valuation#position`). Per-row rounding only where the accounting boundary is the row (journal lines). |
| Allocation (splits, depreciation, shares) | Round each part to the currency's places, put the remainder in the last part so the parts sum to the whole. |
| Display | Format at the currency's places (`finance_money`, `Intl`); never round the value used in a later calculation. |
| Percent/ratios | Not money: out of scope. |
Replace every `round(2)` on money with `MoneyUnits.round(x, currency)` (half-even). Tax code is legally half-up in US rules: keep `Tax::Money` and document it as a deliberate exception.

### 4.3 FX rate precision
Keep today's: rates exact (Rational) up to 12 places stored (`decimal(30,12)`), `Registry.fixed(rate, 20)` for display text in the Valuation results. No change proposed.

### 4.4 Wire format
Today the wire is scale-2 cents under names like `amountMinor`, `*_cents`: ambiguous for any exponent other than 2, and it forces the client to know the convention. Proposal: money on a wire is `{minor, exponent, currency}` (`MoneyUnits.wire`), where `minor` is the integer in the currency's own minor unit. During transition both coexist: existing fields keep scale-2 cents (JPY 1000 stays 100000), and a new field (for example `amount_units`) carries the pair. A reader that sees only legacy fields keeps working. The SQLite client column `amount_cents` keeps its meaning until stage 4.

## 5. Staged migration plan (no stage here is authorized)

0. (this deliverable) `MoneyUnits`, characterization tests, doc. No behavior change.
1. Replace hard-coded `round(2)` and `*100` in calculators by `MoneyUnits` calls, one family per commit, behavior-preserving for 0- and 2-decimal currencies (characterization tests must stay green for those, then be updated deliberately for the changed 3-dec cases). Fixes F6 for JPY/KRW and the rounding-mode divergence.
2. Validators: one shared check (`representable?` for the currency + `storable?` for the column) for ledger, model, controllers, `insert_all!` paths (add a pre-insert check in `ImportPlan` and `BulkInsert`; this closes F5 whatever D5 says).
3. Columns: widen `numeric(15,2)` to `numeric(19,4)` (additive, online: PG widening scale of numeric rewrites the table; use a new column or `ALTER ... TYPE` in a window; the materialization engine, triggers and check constraints that name the columns must be reviewed). This requires a Rails migration and is outside this task's permissions. Money check constraints use `< 10**13`: unchanged.
4. JSON edge and clients: add `{minor, exponent, currency}` fields (4.4), switch Overview/AccountTable `cents` to exponent-aware minor units, add a SQLite migration for a minor-unit column or an exponent column, migrate `amount_cents` per currency (3-dec rows multiply by 10; 0-dec rows divide by 100). Installed apps verify migration checksums, so this is a new migration, never an edit.
5. Activate: allow 3-dec entry for BHD/KWD etc. behind a flag, per currency, after the engine, Report, FIE and exports read minor units.

Risks: a mixed fleet (old app, new server) misreading scale-2 vs minor units; rewriting the SQLite ledger (cannot be rolled back after devices sync, take a backup/export first); engine triggers and `Amounts::Sql` casting numeric scale; summation drift if some paths still round to 2.
Rollback: stages 0 to 2 are code-only and revert by commit. Stage 3 keeps the old column until stage 5 (dual-write, read old); stage 4 keeps legacy fields; stage 5 is a flag.

## 6. Shared module and fixture

`Finance::MoneyUnits` (VERIFIED by `money_units_test.rb`, 8 tests, about 1.15 million assertions): `places`, `minor`, `major`, `round`,
`representable?`, `storable?(amount, currency, scale: 2)`, `wire`, `exact`. Agrees with `Registry.fixed` for all 168 registry
currencies over about 2,400 generated values (scales 0 to 6, negatives, exact halves). Unknown currency raises `MoneyUnits::UnknownCurrency`; floats raise `ArgumentError`; `wire` refuses a lossy amount unless `round: true`.

Equivalent TypeScript: `packages/finance-core/src/universal/currency.ts` (`decimalToMinor` refuses digits beyond the exponent, like `representable?`, but does not round; `minorToDecimalString` is `major` as text) and `src/money.ts` (scale-2 only). There is no TS half-even `round`. Replay: load `test/fixtures/files/finance/money_units.json` in a finance-core vitest; for each case, `decimalToMinor(amount, exponent)` equals `minor` when `representable` is true, `minorToDecimalString(minor, exponent)` equals `rounded` (trailing zeros normalized), and `toStorageCents(minor, exponent)` is non-null exactly when `storable_scale2` is true. A future TS `roundHalfEven` should be checked against the `minor` of the non-representable cases. I did not edit `packages/finance-core/src/index.ts` or add a TS test (claims); the fixture is ready.

## 7. Recommendation for D5 (activate 3-decimal currencies)

Recommendation: do not activate yet; approve stages 0 to 2 now (they fix the live F6 and F5 gaps and need no migration) and revisit D5 after the Task 01 engine ships, with widening to `numeric(19,4)` done together with the engine's own migration so the engine stores minor-unit-correct values from day one.
Alternatives and consequences:
- A. Stay at scale 2 and refuse 3-dec currencies explicitly (remove BHD/KWD etc. from `SELECTABLE`, keep them readable for FX): zero migration, honest UX, but KWD/BHD users cannot track balances exactly; today they can create accounts and then cannot enter fils. Smallest risk.
- B. Widen to scale 4 and activate (stages 3 to 5): correct for all currencies, largest blast radius (columns, SQLite, JSON, exports, installed Stable clients).
- C. Keep today's half-state (accept accounts, refuse third digit): cheap, but KWD settlements already show the F1 loss, and the state invites silent corruption through imports (F5).
