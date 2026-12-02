# Fixed Assets redesign — persistent handoff (after the 2026-12-02 unattended run)

Written for the next engineering session (human or AI) that continues the Fixed Assets redesign. Phase 1 and the
Phase 2 core were implemented in the same run (session `claude-1b37c565`); this file says what exists, the contracts
to keep, and what is still open. Progress log and decisions: docs/progress/FIXED_ASSETS_REDESIGN.md. Architecture:
docs/architecture/fixed-assets.md § Redesign.

## Canonical model (do not add a competing one)

- **Asset**: `Finance::FixedAsset` (`finance_fixed_assets`). Four independent axes: `category` (5 built-in keys +
  `custom_category_id`), `asset_type` (`FixedAssets::Taxonomy::TYPES`), `asset_use` (unspecified/personal/investment/
  business/mixed) and `accounting["classification"]`. Legacy `usage` (personal/income_producing) still switches the
  income metrics (NOI, cap rate, CoC, IRR, LTV, DSCR).
- **Additional Details**: `details` jsonb, keys from `Taxonomy::COMMON_FIELDS` + `CATEGORY_FIELDS[category]`, cleaned by
  `Taxonomy.clean_details` (unknown keys dropped, numbers stored as decimal strings). Sensitive keys:
  `Taxonomy::SENSITIVE_KEYS` — never send to an outside provider or a model.
- **Accounting Details**: `accounting` jsonb, keys `Taxonomy::ACCOUNTING_FIELDS`, validated by
  `Taxonomy.accounting_errors`. Read through `Accounting::Policy.from_asset` (falls back to the legacy
  `depreciation_method` / `useful_life_months` / `residual_value` / `cost_basis` / `acquired_on`; legacy
  `declining_balance` means double-declining).
- **Valuations**: `Finance::FixedAssetValuation`; only `status = confirmed` rows are the value. Engine results are
  `suggested`; `ValuationReview.use!/dismiss!/correct!` change them. Evidence is a jsonb array.
- **Liabilities**: loans are `Finance::BankAccount` rows of a liability type (loan subtypes mortgage/auto_loan/
  personal_loan). Owed = −ledger balance (`BankAccount.balances_for`). Terms: `Finance::LoanTerms` (one per account).
  Links: `Finance::FixedAssetLiability` (unique per asset+loan; `allocation_percent`; allocations of one loan ≤ 100).
- **Simulations**: `Finance::FinancingScenario` — never counted, never changes an account.
- **Display Options**: `Finance::FixedAssetPreference` (global) + `FixedAsset#display_overrides` {"show","hide"}.

## Liability relationship rules

1. `financing_status`: unspecified ("Add later", debt unknown) / fully_owned (0 debt, refused while a loan is linked)
   / financed (set when a loan is linked). Unlinking the last loan returns it to unspecified.
2. Per-asset debt = loan balance × allocation share; one-asset loans are 100%; shared loans without allocation →
   per-asset debt and equity `nil` (`missing: [:loan_allocation]`).
3. Portfolio Outstanding Debt (`Portfolio#outstanding_debt`) counts each loan account once. Net worth still =
   accounts' net worth + gross held asset values (`net_worth_addition`); loans are never subtracted twice.
4. Disposal never settles a loan (`disposal_method` recorded; loans stay linked until the person records payoff).

## Shared services (reuse, don't duplicate)

| Concern | Entry point |
| --- | --- |
| Loan math | `Finance::Financing::{Payment, Amortization, EarlyPayoff, Installments, Refinance, Comparison, Affordability, RepaymentProgress, VariableRate}` — every call returns `Result(status: :ok/:incomplete/:unsupported)` |
| Financing UI | `Finance::FinancingController` (`/app/financing`, `?frame=1` fragment), opener `[data-open-financing]` (+ `data-asset-id`, `data-account-id`, `data-tool`) in `public/financing-engine.js` |
| Book accounting | `Finance::FixedAssets::Accounting::{Policy, Engine, Disposal, Impairment, Register}` |
| Valuation | `ValuationEngine` (evidence → result), `ValuationReview` (records, refresh policy, `run_due!`) |
| Billie (Fixed Assets) | `FixedAssets::Assistant` → `Reply(kind: knowledge/action/answer_to_action)`; execution in `FixedAssetsController#execute` (allowlist `Assistant::ACTIONS`, idempotency key, audit) |
| Entitlements | `FixedAssets::Entitlements` (capability ids below; all granted to all authorized users) |

## Feature identifiers

Module: `fixed_assets` (catalog). Controllers mapped to it: `fixed_assets`, `fixed_asset_records`, `financing` (the
`financing` mapping is in the tax session's working tree of `module_catalog.rb`; it lands with their commit).
Capabilities: `fixed_assets.{portfolio, quick_add, billie_actions, valuation_engine, automatic_valuation,
display_options, additional_details, accounting_details, accounting_engine, register, register_export, disposal}`,
`financing.{engine, simulation, loan_management, scenarios}`.
Billie action types: `fixed_asset.create`, `fixed_asset.valuation.create`, `fixed_asset.loan.link`, `financing.open`.

## Open items (updated 2026-12-02 evening, Phase 3)

| # | Item | Status |
| --- | --- | --- |
| 1 | Global Billie registration | DONE (3fc5d067, fix 6d5ce7c3): 8 commands in BillieCommand::Registry via FixedAssetCommands.build; S1 rules; capabilities.json; page box executes through Gateway#propose/#confirm (e35f500a) |
| 2 | Financing Engine entry points | DONE for Fixed Assets, Cash-flow Forecast, Recurring & Bills (shared partial `finance/financing/_entry`). OPEN: Accounts & Assets liability rows (React app owned by claude-e7c99098 / claude-acctredesign) and Tax pages (claude-ebdfd0-tax, one-line render offered) |
| 3 | Principal/interest split | DONE (dc178bbe): RepaymentSplit/RepaymentRecorder, split an existing transfer, undo. OPEN: a recurring rule cannot carry a split (RecurringPoster posts the full payment as principal) — needs a split-capable recurring template in RecurringRule/RecurringPoster (owned by the recurring sessions) |
| 4 | Reports on the Accounting Engine | DONE (e35f500a): BookValue everywhere; Depreciation is a shim |
| 5 | Market-data providers | Architecture DONE (Provider/Registry/Evidence/Request); every external provider unavailable pending owner licence decisions |
| 6 | Scheduling `rake fixed_assets:valuation_reviews` | OPEN (infrastructure; makes no external requests) |
| 7 | Desktop apps | Unchanged by design: Fixed Assets is website-only (`app: unsupported`); apps open the web page; fixed_asset.* commands are web-client commands |
| 8 | Tax-specific depreciation | Out of scope by design (book accounting only) |
| 9 | Units-of-production usage entry UI | OPEN |
| 10 | Vehicle icon | OPEN: the shared icon set (FinanceHelper#finance_icon) has no car/vehicle glyph; "globe" kept. Needs a new icon (owner/design decision) |
| 11 | Book value as market value | `Metrics#current_value` falls back to book value (labelled "depreciation") and Insights offers "use book value" as a person-confirmed valuation; product decision whether to remove both |
