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

## Open items (updated 2026-12-02 late night, Remaining Blockers Resolution)

| # | Item | Status |
| --- | --- | --- |
| 1 | Loan servicing model | DONE on interim storage (1ade1ce0): `Financing::LoanServicing` holds dated rate periods, the loan-level day count, and fees and escrow per payment. Changes are audited and undoable. `LoanPayments#split` is the one split. BLOCKED: dedicated tables need the `db/schema.rb` handoff from codex-account-sync (requested in billie-coordination/DEMO_MASTER.md; no reply yet) |
| 2 | Desktop offline loan repayments | DONE (86aba9d6): a pending repayment is an adjustment on the paying account; the loan is untouched until the person allocates it on the desktop or on the website. Defence-in-depth guard inside `ledger.ts` is BLOCKED on claude-c3d3766f's claim; exact patch in DESKTOP_LOAN_REPAYMENT_PATCH.md |
| 3 | Reconciliation with bank rows | DONE (233c3b90): a split repayment is settled against its single imported bank row; reversible |
| 4 | React Recurring loan display | DONE (86aba9d6, bundle 9d76ce5c) |
| 5 | Accounts drawer financing entry (website) | DONE (bundle 9d76ce5c). Risk: claude-acctredesign's older uncommitted bundle must be rebuilt from main before it is committed |
| 6 | Consumers on the authoritative contracts | DONE: the asset card's interest paid now comes from recorded repayments (8d930804); Tax uses `#totals` (343bed91); Recurring uses `loan_payment` |
| 7 | Reporting-period rule | DONE (dbdf47dd): the dated rule is stated in Reports; nothing persisted is rewritten |
| 8 | Manual transfer into a loan typed by hand (web or desktop) | Website: the person is told at save time that it counts entirely as principal and where to split it. The transfer is also listed in Financing "Split an existing payment" and in Billie `financing.repayment.review`. Desktop: a typed transfer is unchanged (ledger.ts is claimed by claude-c3d3766f). Blocking or splitting at entry is a product decision |
| 9 | Index-based valuation | Approved as a future optional estimate (owner, 2026-12-02); not a blocker |
