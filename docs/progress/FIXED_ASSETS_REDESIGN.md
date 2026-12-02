# Fixed Assets Redesign — progress, checkpoint and recovery

Session: `claude-1b37c565` (Claude Code, owner-scheduled unattended run, activated 2026-12-02 09:52 CST).
Mandate: owner's two Master Prompts "BillieWeather Fixed Assets Redesign — Phase 1 of 2 (Core Asset Management,
AI Interaction & Valuation)" and "Phase 2 of 2 (Financing, Professional Accounting & Financial Integration)".
The requirement digest is in the "Requirements digest" section at the end of this file.

## How to resume

1. `ops/main-commit.sh claims | grep claude-1b37c565` — my claims (re-claim if released).
2. Read "Checkpoint" below; continue from the first unchecked item.
3. Tests: `bin/rails test test/services/finance/fixed_assets test/services/finance/financing test/integration/finance_fixed_assets_test.rb test/integration/finance_fixed_assets_redesign_test.rb test/integration/finance_financing_test.rb` (local test DB only; see memory "Rails test & walkthrough setup").
4. Commit only claimed paths with `ops/main-commit.sh commit claude-1b37c565 -m ... <paths>`.
   `db/schema.rb` is claimed by codex-account-sync with an uncommitted hunk: commit **only my hunk and the
   version bump** (owner-approved precedent 2026-12-02, commits 9c0a2f7 / 7e464a6), never their hunk.

## Coordination constraints found at activation

- `app/services/billie_command/registry.rb`, `gateway.rb`, `system_one/lexicon.rb`, `execution/validator.rb`
  are claimed by `claude-e7c99098` with uncommitted edits → global Billie command registration of new
  fixed-asset/financing commands is BLOCKED (claim). Fixed Assets gets its own Billie box that follows the
  same contract (intent → structured action → editable preview → validation → confirmation → execution →
  refresh) and reuses Drafting / Ai::Gateway; the global registry patch is prepared in the handoff doc.
- `config/routes.rb` claimed by codex-account-sync → all new routes go in `config/routes/finance_fixed_assets.rb`.
- Desktop apps list Fixed Assets as website-only (`unsupported`), so Web is the implementation surface;
  macOS/Windows open the web page (unchanged contract).

## Decisions (made without owner guidance — reversible)

- D1 Keep the existing canonical model (`finance_fixed_assets` + valuations + liability links + cash flows +
  transaction links). No competing asset model.
- D2 New columns are additive; `details` and `accounting` are jsonb so type-specific Additional Details and
  Accounting Details need no per-field migrations.
- D3 `asset_use` (unspecified/personal/investment/business/mixed) is a new column independent of category and
  of the legacy `usage` flag; `usage = income_producing` remains the switch for NOI/cap-rate metrics.
- D4 `financing_status` (unspecified/fully_owned/financed). Unspecified is never treated as zero debt.
- D5 `precious_metals` category key is kept (DB constraint, existing data); its label becomes
  "Valuables & Collectibles".
- D6 Liabilities stay loan accounts (`finance_bank_accounts`, liability types). Loan terms live in a new
  `finance_loan_terms` row per loan account; simulations in `finance_financing_scenarios`, never in accounts.
- D7 Market valuation providers: none enabled (no approved/licensed API; no scraping, no paid calls). The
  Valuation Engine ships with evidence-based methods that are real: user estimate, appraisal, purchase-price
  and book-value references, and user-entered comparable sales. Provider adapters are registered as
  `unavailable` with the documented reason.

## Checkpoint

- [x] Activation, repo audit, claims
- [x] Phase 1+2 migrations (20261202200000, 20261202210000) + models (12:10)
- [x] Services: Taxonomy, DisplayOptions, FinancingChoice, ValuationEngine, ValuationReview, Assistant; Metrics/Portfolio
      allocation + unknown financing; Accounting engine (subagent, 21 tests); Financing core (subagent, 51 tests)
- [x] UI: index, Quick Add dialog, form, financing selector, register, asset detail sections; fixed-assets.js/css
- [x] Financing Engine controller + modal + 6 locales (subagent, 10 tests)
- [x] Translations of fixed_assets_redesign.*.yml (5 languages, key parity 419/419)
- [~] module_catalog.rb "financing" mapping — added by claude-ebdfd0-tax in their working tree; lands with their
      next commit (until then test/models/finance/module_catalog_test.rb lists "financing" as unmapped)
- [x] Disposal workflow (method, gain/loss vs carrying amount, debt not auto-settled), LTV/DSCR, Entitlements
- [x] Docs: architecture § Redesign, handoff/fixed-assets/PHASE2_HANDOFF.md, VALUATION_PROVIDERS.md
- [x] Commit d1c0c52 (schema.rb own-hunk method) → Dev deployed d1c0c52, both migrations applied to Neon development
- [x] Headless smoke test (test server :3100, synthetic user deleted afterwards) — passed, no JS errors
- [x] Final Chinese report: docs/progress/FIXED_ASSETS_REDESIGN_REPORT_zh.md
- Remaining open items: docs/handoff/fixed-assets/PHASE2_HANDOFF.md § Open items
- [ ] Phase 2 integration (net worth, forecast, reports), tests, commit
- [ ] Final Chinese report

## Phase 3 — Completion and Cross-Module Integration (owner instruction, 2026-12-02 evening)

### Retrospective approval of d1c0c52 / fa6d493 (schema.rb own-hunk commit)

The owner conditionally approved keeping d1c0c52 and fa6d493, subject to verification. Verified 2026-12-02 by
claude-1b37c565:
- `git show d1c0c52 -- db/schema.rb` contains only the hunks of migrations 20261202200000/20261202210000 and the
  version bump; fa6d493 does not touch db/schema.rb or db/migrate.
- codex-account-sync's `official_account_sync_runs` hunk is still uncommitted in the working tree (not staged, not
  reverted), and its migration file `20261201100300_create_official_account_sync_runs.rb` is still untracked;
  their claims on db/schema.rb and the migration are intact (`ops/main-commit.sh claims`).
- Migration ordering: later migrations by other sessions (20261203090000, 20261203091000, 20261203120000) were
  committed on top; HEAD schema version is 2026_12_03_120000; Development applied all of them (dev-update status:
  deployed c9b1b84e, last failure none).
This approval is specific to these two commits. It is **not** standing permission to commit inside another
session's claimed file or to bypass platform permission controls.

### Phase 3 checkpoint
- [x] Approval verification (above)
- [x] Global Billie: 8 commands, handlers, S1 seed rules, tool-selector family, capabilities.json, corpus relabel (3fc5d067);
      circular-load fix (6d5ce7c3) after the Dev eager-load gate rejected dc178bbe (Dev kept the previous build)
- [x] Page Billie actions through BillieCommand::Gateway#propose/#confirm + undo bar (e35f500a)
- [x] BookValue everywhere, Reports depreciation/disposals, valuation Provider/Registry/Evidence (e35f500a)
- [x] Repayment split, split existing payment, one recurring payment per loan, forecast counts it once (dc178bbe)
- [x] Financing Engine entry partial on Forecast and Recurring (6d5ce7c3); Feature Library description (cc4bcb4f)
- [~] Accounts & Assets / Tax entry points: owned by other sessions (offered; see handoff #2)
- [x] Three unrelated failures from the first run: test/i18n and module_catalog_test pass on current HEAD
- [x] Chinese report: docs/progress/FIXED_ASSETS_REDESIGN_REPORT_zh.md § Phase 3

## Requirements digest (owner Master Prompts, condensed; owner text is authoritative)

Phase 1: Universal Billie contract (Knowledge / NL→Action / Answer→Action; NL → intent → structured action →
editable preview → validation → confirmation → execution → UI refresh; never arbitrary SQL). Page: compact
header (Fixed Assets; Financing Engine secondary → modal; + Add asset primary), compact Billie box ("Ask a
question or describe an asset..."), portfolio summary (Total Asset Value, Outstanding Debt, Net Equity; unknowns
disclosed, never 0), My Assets with search/filters/sort/Display Options. Empty state: "No assets yet / + Add your
first asset / Start with what you know. Add more details anytime." — no zero metrics. Quick Add: Billie / import
document / scan image / manual, converge into one workflow; core form: Asset Type (searchable), Category
(suggested), Name, Currency (workspace default), Acquisition Cost, Current Market Value, Asset Use
(Not specified/Personal/Investment/Business/Mixed), Financing one-row selector (Add later default / Fully owned /
Link existing loan / Add new loan). Two collapsed sections: Additional Details (type-adaptive fields) and
Accounting Details (Asset ID, classification PP&E/Investment Property, capitalized cost/date, in-service date,
useful life, residual, method, business-use %, cost center, department, opening accumulated depreciation,
opening carrying amount, notes; suggestions labelled). Taxonomy: Real Estate, Vehicles, Equipment, Valuables &
Collectibles, Other + custom. Valuation Engine with "Estimate market value" link; result shows value, range,
currency, date, method, sources, comparable count, confidence, condition assumptions; Use / Adjust / Dismiss;
never fabricate; per-asset refresh weekly/monthly/quarterly/manual; review-based by default; history with
corrections. My Assets cards: icon, name, category, use, value, debt, equity; Value Change hidden by default;
Display Options (15 metrics) global + per-asset overrides, Reset to Default, persisted; neutral depreciation
styling. Asset detail with contextual modules only. Entitlements: everything available; separate flags /
entitlements / preferences / visibility / authorization; no paywalls. Tests incl. tenant isolation, i18n.

Phase 2: Shared Financing Engine (modal; loan calculator, amortization, early payoff, installments, refinancing,
loan comparison, affordability, My Loans); Simulation vs Management modes; canonical loan data (lender, rate vs
APR, frequency, payment, dates, fees, prepayment, collateral, status), partial info allowed; multi-loan per asset
and multi-asset per loan with allocation, each liability counted once, no fabricated per-asset equity;
repayment progress; complete Link/Add-new-loan flows. Accounting Engine: straight-line, declining, double-
declining, units of production, non-depreciable, not specified; land not depreciated; opening balances;
market vs book separation; no auto impairment. Asset detail modules (financing, income/expenses, investment
performance NOI/cap rate/CoC/ROI/LTV/DSCR, accounting overview, maintenance/insurance, documents/history).
Fixed Asset Register (Portfolio | Accounting selector, columns, export). Lifecycle incl. disposal workflow (loan
not auto-settled). Cross-module integration (overview, net worth, forecast, reports, Billie). Multi-currency via
central FX. Tests and financial reconciliation; final report distinguishing operational / partial / blocked.
