# Fixed Assets

Fixed Assets is the Financial Management module for physical things a person owns: real estate, vehicles,
equipment, precious metals and collectibles, and other physical assets, plus the person's own categories and
subcategories. It sits after Accounts & Assets in the catalog
(`packages/shared-types/schema/module-catalog.json`, order 50). It is available on the website
(`/app/fixed-assets`). The apps list it as website-only (`unsupported`) and open it there, the same way they
handle Cash Flow Forecast.

## Data model (migration `20261201120000_create_finance_fixed_assets`)

The migration only adds tables, and every table is scoped to its owner. Each reference is a composite foreign
key on `[id, user_id]`, so the database itself refuses a link to another person's row.

| Table | What it holds |
| --- | --- |
| `finance_fixed_assets` | name, category (+ optional own category), use (personal / income-producing), currency (fixed after creation), ownership %, location, acquisition date, purchase price, acquisition costs, depreciation method / useful life / residual value, include-in-net-worth, archived, disposal date / price / costs, note |
| `finance_fixed_asset_valuations` | dated values (100% of the asset) with a source (my estimate, appraisal, market estimate, purchase price, tax assessment, AI suggestion confirmed by me, other) |
| `finance_fixed_asset_liabilities` | a link to a **loan account** (`finance_bank_accounts`) and, optionally, its original principal. Unique per account |
| `finance_fixed_asset_cash_flows` | expected income and costs (rent, operating, maintenance, insurance, property tax, loan payments, improvements) with a frequency, dates, a reminder date and an optional Recurring & Bills rule |
| `finance_fixed_asset_transactions` | a link from a real transaction to the asset, with a role. Unique per transaction |
| `finance_fixed_asset_categories` | the person's own categories (two levels) under the five built-in ones |

Documents are Active Storage attachments on the private database service, the same storage receipts use.
Accepted types are PDF, images, TXT and CSV, with a maximum of 15 MB per file and 20 files per asset. Files are
served with a sandboxing CSP.

## Single source of truth and no double counting

- **Loans** stay loan accounts. The amount owed is the account's ledger balance, read live. A loan account can
  belong to only one asset (unique index).
- **Money** stays in transactions. A link only records which asset a transaction belongs to. A transaction can
  belong to only one asset (unique index), and it still counts once in Transactions, Reports and the forecast.
- **Estimates vs actuals.** NOI uses the transactions linked in the last 12 months when there are any. Otherwise
  it uses the person's estimates. The two are never added together.
- **Net worth** = the accounts' net worth (which already includes every loan account) + the gross value of held
  assets marked "include in net worth". Equity is shown on its own and never added, because adding it would
  subtract the loans a second time.
- **Forecast.** Asset income and costs enter the Cash-flow Forecast only after they become Recurring & Bills
  rules. Each one is then counted once, by its rule. The forecast page lists the items that are not scheduled
  yet.
- **Non-cash.** Valuation changes and depreciation change value and equity. They never change account
  balances, income or spending. Reports shows them in a separate "non-cash" section.

## Calculations (`app/services/finance/fixed_assets`)

`Metrics` computes one asset's figures in the asset's own currency. `Portfolio` converts the totals into the
reporting currency through `Fx::Valuation` (the central daily reference rates). An asset that has no rate is
counted as `unknown` and left out of the total; it is never converted at 1:1.

- Value = the latest valuation on or before today × ownership share. Without a valuation, the depreciated book
  value is used and labelled as such. Without either, the value is **unknown**.
- Cost basis = (purchase price + acquisition costs) × share + capital improvements from linked transactions.
- Unrealized gain/loss = value − cost basis. Realized gain/loss (after disposal) = (sale price − selling
  costs) × share − cost basis.
- Book depreciation (since 2026-12-02): one engine, `BookValue` → `Accounting::Engine` with `Policy.from_asset`
  (Accounting Details, falling back to the legacy columns; legacy `declining_balance` = double-declining with switch to
  straight-line). A day's figures are those at the end of its month; a period's charge covers every calendar month it
  touches; a disposed asset stops depreciating in its disposal month; land / non-depreciable gives 0; no policy gives
  "not specified" (never 0). Book value never reads valuations; market value never reads book value except the
  labelled "depreciation" fallback of `Metrics#current_value` when no valuation exists.
- Income-producing assets only: NOI, cap rate (NOI / value), cash-on-cash ((NOI − debt service) / (cost −
  original principal)), and IRR (XIRR over the actual dated flows, after at least one year of ownership).
- Total return = gain + net operating income actually received since acquisition. For an income-producing
  asset with no linked transactions, the total return is unknown rather than appreciation-only.
- Loan repayment progress = (original principal − owed) / original principal.

When an input is missing, the figure is `nil`, and the page names what is needed. A missing input is never
treated as 0.

## AI

- **Drafts** (`Drafting`) turn a sentence or a document into form values. The person always reviews and saves
  the form; nothing is saved by the draft. BillieWeather AI is used only when the person ticks consent for
  that request, through `Ai::Gateway`, which applies the policy, the privacy filter and the limits. Otherwise a
  local rule parser fills in what it can.
- **Documents.** Text PDFs, TXT and CSV are read on the server. Images are read only when on-server OCR is
  enabled (`Finance::LocalOcr.available?`), and the OCR setting is never overridden.
- **Insights** (`Insights`) come in two parts. The observations need no AI: stale valuations (with the book
  value offered as a valuation), high loan-to-value, negative equity or NOI, missing inputs, and due
  reminders. The optional AI analysis needs consent and receives a minimized payload: categories, use and
  figures only, with no names, locations, notes or documents.

## Cross-module integration

| Page | What shows |
| --- | --- |
| Financial Overview, Accounts & Assets | Fixed assets summary: value, equity, accounts net worth, net worth including fixed assets |
| Reports | Non-cash section: valuation change; book depreciation for the period (Accounting Engine via BookValue); disposals (carrying amount, book gain/loss) |
| Cash-flow Forecast | Expected asset income and costs not yet scheduled; a loan's recurring payment (liquid → loan transfer rule) as one outflow; Financing Engine entry (affordability) |
| Recurring & Bills | "From <asset>" on rules created from an asset; one recurring payment per loan from My Loans; Financing Engine entry (My Loans) |
| Transactions / Accounts | Loan repayments recorded from My Loans: principal = transfer to the loan (reduces the liability), interest and fees = expenses (docs/handoff/fixed-assets/REPAYMENTS.md) |
| Billie (command bar, Ask Billie, apps' interpreter) | fixed_asset.* and financing.simulate commands (BillieCommand::FixedAssetCommands; docs/architecture/billie-command.md) |
| AI Insight | Asset observations and a link to the analysis |
| Delete my financial data | Removes every asset table and purges the documents |

## Feature Management

Settings › Features & Sidebar shows one compact row per module (64 px): icon, name and description, Open, a
shown/hidden state, and the sidebar switch. Availability and sidebar visibility are separate: every listed
module is available, and the switch only changes the sidebar. The "Not available yet" filter appears only
while some grouped module is unavailable.

## Redesign (Phase 1 + Phase 2, 2026-12-02)

Progress, decisions and recovery: docs/progress/FIXED_ASSETS_REDESIGN.md. Phase 2 handoff and remaining work:
docs/handoff/fixed-assets/PHASE2_HANDOFF.md. Valuation providers: docs/handoff/fixed-assets/VALUATION_PROVIDERS.md.

### Page

Compact header (Fixed Assets · Financing Engine · + Add asset) → Billie box → summary (Total Asset Value,
Outstanding Debt, Net Equity; partial coverage stated, never zero-filled) → My Assets (search, category, use, status,
sort, Display Options, Portfolio | Accounting). Empty state: "No assets yet / + Add your first asset". The Quick Add
dialog (`#quick-add-asset`) offers Billie, document, image (only when on-server OCR is enabled) and manual entry; all
end in the same form (`_form`) and the same `create` action. The Financing Engine opens as a dialog
(`#financing-engine-dialog`, fragment `/app/financing?frame=1`), and as a full page without JavaScript.

### Data model additions (migrations 20261202200000, 20261202210000; additive)

| Where | What |
| --- | --- |
| `finance_fixed_assets` | `asset_type` (Taxonomy key), `asset_use` (unspecified/personal/investment/business/mixed), `financing_status` (unspecified/fully_owned/financed), `details` jsonb (Additional Details), `accounting` jsonb (Accounting Details), `valuation_refresh`, `valuation_auto_apply`, `valuation_next_review_on`, `display_overrides` jsonb, `disposal_method` |
| `finance_fixed_asset_valuations` | `status` (confirmed/suggested/dismissed/corrected), `method`, `currency` (original), `range_low/high`, `confidence`, `comparable_count`, `evidence` jsonb, `condition_assumption`, `corrects_id`, `confirmed_at` |
| `finance_fixed_asset_liabilities` | `allocation_percent`; unique per (asset, loan) instead of per loan, so a loan can secure several assets |
| `finance_fixed_asset_preferences` | global Display Options per person (`columns`, `strong_loss_color`, `revision`) |
| `finance_loan_terms` | optional contractual terms of one loan account (rate vs APR kept apart; every field may be unknown) |
| `finance_financing_scenarios` | saved simulations; never a real record |

### Rules added

- "Add later" financing = unknown debt; "Fully owned" = confirmed zero; linked loans = the loan accounts' balances.
- A loan linked to several assets: per-asset debt = balance × allocation; without allocation per-asset debt and
  equity are unknown. Portfolio Outstanding Debt counts each loan account once.
- Only confirmed valuations are the value. Suggestions wait for Use / Adjust / Dismiss; corrections never overwrite.
- Value Change and other gain/loss figures are hidden by default (Display Options); negative equity is always shown.
- Book values (Accounting Engine, `app/services/finance/fixed_assets/accounting`) and market values never change each
  other. Impairment is evaluated for display only.
- Disposal never settles linked loans.

### Services

`Taxonomy`, `DisplayOptions`, `FinancingChoice`, `ValuationEngine`, `ValuationReview`, `Assistant` (Billie),
`Accounting::{Policy, Engine, Disposal, Impairment, Register}` and `Finance::Financing::*` (shared calculation core:
Payment, Amortization, EarlyPayoff, Installments, Refinance, Comparison, Affordability, RepaymentProgress,
VariableRate). Background: `Finance::FixedAssetValuationRefreshJob` / `rake fixed_assets:valuation_reviews`.

### Phase 3 (2026-12-02 evening): integration
- Global Billie: `BillieCommand::FixedAssetCommands` (8 commands) in the registry; writes through
  `FixedAssets::Operations`; the page's Billie box executes its actions through `Gateway#propose/#confirm` (audit,
  command record, one-shot undo bar). The page's local `Assistant` only answers questions from the person's data and
  prepares previews; it no longer has its own execution path.
- Valuation evidence: `FixedAssets::Valuation::{Provider, Registry, Evidence, Request}` (docs/handoff/fixed-assets/VALUATION_PROVIDERS.md).
- Repayments and recurring sync: `Finance::Financing::{RepaymentSplit, RepaymentRecorder, LoanRecurringSync}`.
- Shared Financing Engine entry partial: `render "finance/financing/entry", tool:, account_id:, asset_id:`.
