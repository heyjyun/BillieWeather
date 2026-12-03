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

## Open items (updated 2026-12-02 night, Final Closure)

| # | Item | Status |
| --- | --- | --- |
| 1 | Global Billie registration | DONE: 10 commands (8 from Phase 3, plus `financing.repayment.record` / `financing.repayment.review`, daf34296). `recurring.confirm` posts loan rules with the engine's split (f3f35bab) |
| 2 | Financing Engine entry points | DONE: Fixed Assets, Forecast, Recurring, Accounts & Assets (Rails panel, plus a drawer entry in the shared React page) and the Tax Deductions tab (343bed91). The website drawer button needs the next rebuild of `public/accounts-table.js` from committed main (another session has an uncommitted rebuild) |
| 3 | Recurring loan payment allocation | DONE (f3f35bab): `Financing::LoanPayments` is authoritative. Every posting path allocates principal / interest / fees / escrow; unknown interest is refused; canonical event key; day counts; partial, principal-only and payoff payments; correction of earlier full-principal payments; forecast dedup; `#totals` read contract; recurring JSON `loan_payment` (34cc63bc). OPEN: the desktop offline recurring poster (`clients/universal/src/recurring/localBackend.ts`, claimed by another session) has no loan terms, and the React Recurring page does not yet display `loan_payment` |
| 4 | Reports on the Accounting Engine | DONE. Original depreciation convention restored for legacy assets (`elapsed_months`, 8dbfb041); the convention is shown |
| 5 | Market-data providers | Architecture DONE; free/public sources researched (VALUATION_PROVIDERS.md); no adapter. An index-based adapter needs a migration and an owner decision on showing index estimates |
| 6 | Valuation review scheduling | DONE (8dbfb041): daily in-process review thread plus rake task; "Reviewed, value unchanged" action |
| 7 | Desktop apps | Fixed Assets and Financing open the website; Accounts drawer entry in Dev.app (343bed91) |
| 8 | Tax-specific depreciation | Out of scope by design |
| 9 | Units-of-production usage entry | DONE (8dbfb041) |
| 10 | Vehicle icons | DONE (343bed91, 8dbfb041) |
| 11 | Book value as market value | DONE (8dbfb041): `FixedAssets::Values` contract; unknown stays unknown; "use book value" removed |
| 12 | Loan servicing columns (dated rate history, day count on the loan) | BLOCKED: needs a migration; `db/schema.rb` is claimed by codex-account-sync (Codex, unreachable). Day count, escrow and fees live in the repayment rule template meanwhile |
