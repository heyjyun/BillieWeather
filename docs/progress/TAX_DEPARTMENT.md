# Tax Department — execution log and recovery checkpoint

Owner session label: `claude-ebdfd0-tax` (Claude Code session billieweather-46). Started 2026-12-02 09:52 CST
under the owner's unattended-execution instruction (Master Prompt "BillieWeather — Independent Tax Department").

## How to resume

1. `ops/main-commit.sh claims | grep claude-ebdfd0-tax` shows the paths this work owns.
2. Read "Status" and "Next" below; the latest commit touching these paths is the last verified checkpoint.
3. Run the targeted suites listed under "Tests" before continuing.

## Decisions (for owner review)

- D1 Persistence: `db/schema.rb` and `config/routes.rb` were claimed by `codex-account-sync` (uncommitted
  Official Account Sync work) during this run, so no new tables could be committed without breaking every
  session's test schema. The Tax domain is stored as an append-only, versioned JSON document per account
  (`Tax::WorkspaceStore`) in the existing `finance_insights` table under kind `tax_workspace` (all existing
  queries are kind-scoped; account deletion already cascades). The store is an adapter: moving to dedicated
  tables later only replaces `Tax::WorkspaceStore`. Every save is a new revision (= profile history).
- D2 Routes live in `config/routes/tax.rb`, appended by `config/initializers/tax_department.rb` (same pattern as
  Demo Studio), so the shared routes file is untouched. `/app/tax` keeps serving Tax Preparation.
- D3 Module ids: the existing `tax_preparation` id is kept (preserves saved sidebar choices); five new ids:
  `tax_overview`, `tax_profile`, `tax_planning`, `tax_advisor`, `tax_filing`. All default hidden (Tax is not
  enabled for new users); never region-gated.
- D4 Native apps: the six Tax modules are `unsupported` on the app surface in this run (website first, like
  Forecast). The domain contract (`packages/tax-knowledge`) is language-neutral JSON so a native port reuses it.
- D5 Calculations: deterministic BigDecimal engine driven by versioned rule packs with official source URLs.
  Only rule packs whose figures were read on official pages are marked `verified`; everything else is
  knowledge-only and calculations report `unsupported`/`incomplete` instead of numbers.
- D6 External actions (advisor invitations, e-filing, payments) are gated off; nothing simulates success.

## Status

| Phase | State |
| --- | --- |
| 0 Audit & research | audit done; research agents running |
| 1 Foundation | in progress |
| 2–8 | pending |
| 9 Validation | pending |
| 10 Delivery | pending |

## Audit findings (Phase 0)

- Existing tax code: `Finance::TaxPreparationController` (`/app/tax`, JSON FX evidence export, AI tax
  checklist via `Finance::InsightGenerator` kind `tax`), view `finance/tax_preparation/show`, `finance_profiles.tax_country`
  / `tax_profile` (single label personal/self_employed/business), `finance_transactions.tax_review` flag,
  `Finance::Insight` kinds general/tax. AI Insight already has no Tax tab (separated earlier); the general
  analysis still carries a short `tax_preparation` checklist section (kept: summary, not a workspace).
- Sidebar task (d75bbab) already made `tax` an independent catalog group containing `tax_preparation`.
- Native client: no tax code beyond i18n labels and `ModuleUnavailable`.

## Next

See the phase table. Commits are listed below as they land.

## Commits

(none yet)
