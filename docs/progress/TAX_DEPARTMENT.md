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

## Status (updated 2026-12-02 ~13:00 CST)

| Phase | State |
| --- | --- |
| 0 Audit & research | done: audit below; docs/research/tax-competitive-matrix.md (39 rows, verified/assumption labels, e-file requirements); docs/research/tax-official-rules.md |
| 1 Foundation | done: catalog v7 (six modules, group tax, default hidden, no region gating), routes file, Tax extracted from AI Insight (already separate; legacy checklist kept in Preparation › Review) |
| 2 Adaptive profile | done: NL input (deterministic EN/ZH + optional consented BAIE S2), proposals with confirmation, multi-label classification, follow-up questions, manual editing, provenance/status, contradictions, multiple subjects, history (revisions) |
| 3 Tax accounting | done: transaction mapping (separate from categories, fingerprints, needs_review), deductions/credits view, payments (de-duplicated), documents linked to receipts |
| 4 Knowledge & rules | done: packages/tax-knowledge (fact catalog, jurisdictions, verified US federal 2025/2026 packs with sources), coverage tracking, deterministic engine, independent reference fixtures |
| 5 Overview & planning | done: dashboard, obligations (1040-ES dates, safe harbor), payments, forecast with steps/sources/assumptions, reserve, opportunities, scenarios |
| 6 Preparation | done: classification workflow, checklists, documents, readiness, validation, JSON/CSV workpaper with snapshot |
| 7 Advisor | foundation done: advisors (unverified), consented scoped grants with expiry/revocation, packages, review requests, audit. Invitations/advisor sign-in: gated (not built) |
| 8 Filing | foundation done: readiness, workpaper preview (watermarked), methods (native e-file disabled), user-reported filing history |
| 9 Validation | done for web: see Tests |
| 10 Delivery | Development via commit hook; native Tax pages not built (catalog `unsupported` on app) |

## Tests (latest run)

- `bin/rails test test/services/tax test/integration/finance_tax_department_test.rb`: all pass (tax services 35 tests; integration 12 tests incl. every page × tab × 6 languages).
- Catalog/sidebar/feature library/workflow/module-preferences suites: pass after updating expectations for catalog v7.
- `test/i18n/locale_completeness_test.rb`: billie_tax passes; one pre-existing failure in billie_ledger (not this work).
- Language evaluation (24 labelled cases): precision 0.976, recall 0.976, intent accuracy 1.0, forbidden-fact violations 0 (floors enforced in test).
- Calculation: 14 reference cases from an independent Python implementation match exactly; hand-checked 2025 single $60,000 wages = $5,071.50.

## Audit findings (Phase 0)

- Existing tax code: `Finance::TaxPreparationController` (`/app/tax`, JSON FX evidence export, AI tax
  checklist via `Finance::InsightGenerator` kind `tax`), view `finance/tax_preparation/show`, `finance_profiles.tax_country`
  / `tax_profile` (single label personal/self_employed/business), `finance_transactions.tax_review` flag,
  `Finance::Insight` kinds general/tax. AI Insight already has no Tax tab (separated earlier); the general
  analysis still carries a short `tax_preparation` checklist section (kept: summary, not a workspace).
- Sidebar task (d75bbab) already made `tax` an independent catalog group containing `tax_preparation`.
- Native client: no tax code beyond i18n labels and `ModuleUnavailable`.

## Final development release (2026-12-02, second owner instruction)

Scope: keep Overview/Profile/Planning/Preparation as built; Tax Advisor and Tax Filing become coming-soon placeholders;
dedicated Tax tables; native app pages with offline support; Billie (answer + action) in Tax; Development release.

Decisions taken without explicit owner guidance:
- D7 Storage model: dedicated tables hold the same versioned JSON workspace (current row + append-only, hash-chained
  revisions) instead of one table per entity. Keeps every tested service unchanged, gives integrity/audit/rollback, and
  stays backend-neutral. Normalizing selected entities (e.g. mappings) can follow later behind Tax::WorkspaceStore.
- D8 db/schema.rb was still claimed by codex-account-sync (uncommitted since 12-01): committed only this migration's
  hunk on top of main (same method as 9c0a2f7 / 7e464a6 / d1c0c52 / 0ce2ee4); their hunk and claim untouched.
- D9 The migration copies the interim finance_insights rows and keeps them (additive, rollback-safe); deleting them is
  a later, separately reviewed step after `tax:storage:reconcile`.
- D10 Advisor/Filing stay `available` in the catalog (so they can be shown/hidden) with a Coming soon page; the
  `coming_soon` catalog state would remove them from the Feature Library. Advisor/filing services and endpoints removed.
- D11 One Billie engine for Tax (Tax::Assistant) behind three surfaces: Tax pages, app API, command bar. Item-level
  editing happens on the Tax pages and in the app; the command bar uses its standard preview/confirm/undo.
- D12 AI explanations use the existing BAIE `insights` task, consent per request, computed answer only.
- D13 Native app: cache in the account's own SQLite settings (no SQLite migration; that directory was claimed);
  command-bar tax.* commands are web-only in platforms.json (the app has native pages + Billie panel).

Commits: 580bfbb Dev.app build fix · c882cfb dedicated storage + migration · 4dd9c02 coming soon · 457a596 app Tax API ·
e26ad57 Billie in Tax · 5fbb648 tax.* commands · 7c1e872 fixes (revocation routes, plural variables, safe links) ·
d7532c7 native app pages. Peers: 76d61d1 (Tax pages in the command URL allowlist), 4b42023 (command bar bundle rebuilt).

Development: migration 20261203120000 applied to Neon development (15:10); `tax:storage:reconcile` 0 interim
accounts, 0 mismatches; `tax:storage:verify` 0 failures (Development had no interim Tax rows).

Tests (git-archive exports of main + these files): Rails Tax/Billie Command/integration/catalog/localization/revocation
suites 492 tests, 0 failures; client full run 2195 tests, failures only pre-existing (scanned-PDF OCR) plus the
bundle-freshness check fixed by 4b42023; client typecheck clean.

## Next

See the phase table. Commits are listed below as they land.

## Commits

- 5ea0162 foundation (knowledge, store, profile, language, engine, research)
- d1975da six pages, catalog v7, translations, tests (deployed to Development)
- 72f29f5 app sidebar layout test
- 58cc602 TypeScript engine (packages/tax-knowledge/src)
- final report: docs/reports/tax-department-report-2026-12-02.zh-CN.md

## Remaining / blocked

Advisor accounts/invitations and e-filing (coming soon; need product decisions and authorization); professional review
of rule packs; more jurisdictions (only with official sources); sync of the Tax profile to finance_profiles; removal of the
interim finance_insights rows after reconciliation; Production release only on explicit owner instruction.

## Tax Intelligence 2.0 (2026-12-03, owner spec "BillieWeather — Tax Intelligence 2.0")

Owner session label: `claude-3de05676` (account 2). Scheduled start 2026-12-03 05:51 America/Chicago via a launchd
resume job (`com.billieweather.tax-intelligence-resume`), fixed once by the Acting Engineering Director (account 1
config dir, then launchd `ProcessType`) and resumed several times across the day as the 5-hour usage window reset.

Audit first (per CLAUDE.md "preserve and improve... instead of unnecessarily rebuilding"): the Tax Department above
was already built, not the "legacy admin form" the owner's spec assumed. No part of it was rebuilt. Work this pass:

- The spec's six named classification bugs were each checked against the actual code with file:line evidence
  (not reproduced from a description): HOA-as-tax, payroll-as-complete-wages, mixed personal/business, duplicate
  income/deduction and multi-currency all had no evidence, or were already handled conservatively (see commit
  5380af75's message for the per-bug findings). One was real and fixed: `Tax::TransactionMapping`'s
  `CONFIDENCE = {category: 0.7, root: 0.6, kind: 0.4}` was a fixed constant shown to the person as a false-precision
  percentage, identical across unrelated transactions. Replaced with qualitative tiers (learned/matched/weak) in
  the service, the Rails view, the client API, the TS type, the native React view, and all 6 locales.
- Tax Filing replaced its coming-soon placeholder with a real readiness → export → outcome journey
  (`Tax::Filing`, reusing `Tax::Readiness`/`Tax::Workpaper` unchanged; no migration — the workspace already
  reserved an empty `filings` collection). The person records their own method/status/filed-on/confirmation
  number/amounts; BillieWeather never files, pays or transmits anything.
- Tax Advisor replaced its coming-soon placeholder with honest external directories (IRS preparer directory,
  QuickBooks tax-advisor search, a pointer to the person's state board) plus a private "my advisors" contact list
  (`Tax::Advisor`, reusing the reserved `advisors` collection). No paid geolocation/directory API was activated;
  web research found none with a free tier compatible with bulk/systematic lookups (Google Places is paid, OSM
  Nominatim forbids systematic use), so live search was deliberately not built rather than faked. The scoped,
  revocable advisor-access-grant feature the spec also asked for (the workspace already reserves `grants` and
  `reviews` collections for it, from the 2026-12-02 prototype D10 later removed) was deliberately **not** rebuilt
  this pass: it is a real access-control feature that deserves its own design/security review, not a rushed
  implementation under repeated same-day session interruptions.
- Two leftover rendering bugs found and fixed while building the above: the shared `coming_soon.html.erb` view
  and `TaxWorkspaceContext::COMING_SOON` were dead once both modules became real (removed, along with the
  now-unreachable `tax_coming_soon?` branch in the shared Tax header partial); the Tax Overview "next steps"
  links still showed a hardcoded "Coming soon" badge on both the Advisor and Filing links (missed when Filing
  was built) — removed from both.

Not done this pass, disclosed rather than silently skipped:
- Native app (clients/universal / Tauri macOS+Windows) parity: the website got both new journeys; the native
  Tax pages still show their own coming-soon placeholder for Filing and Advisor. The owner's spec asked for
  Web/macOS/Windows parity; this is a known, disclosed gap, not a claim of parity that doesn't exist.
- The spec's competitive-research request covering FreeTaxUSA, Keeper Tax, H&R Block, the QuickBooks ProAdvisor
  program and IRS/state preparer directories was done ad hoc (WebSearch, used to source the Advisor directory
  links above and to decide against a live geo/directory API) but not written up as its own document the way
  `docs/research/tax-competitive-matrix.md` covers QBO/TurboTax/Xero from the 2026-12-02 pass.
- The shared design system / sidebar-scrolling bug the spec described (Preparation/Advisor/Filing hidden behind
  Settings) was checked by reading `public/billie.css`'s `.bw-module-nav`/`.bw-business-nav`/`.bw-system-nav`
  rules: at ≥761px the sidebar is a CSS grid (`grid-template-rows: auto auto minmax(0,1fr) auto auto`) with the
  scrollable module list in its own row and Settings pinned in the row below it, which does not reproduce the
  described bug as committed. Not independently re-confirmed with a live browser screenshot (no Playwright
  available in this checkout without installing it, and the shared Dev build pipeline was mid-failure on an
  unrelated commit at the time — see below), so treat this as a code-reading conclusion, not a tested one.

Tests: `bin/rails test test/services/tax/ test/integration/finance_tax_department_test.rb` — 74 tests, 0 failures
(1 pre-existing error from another session's in-progress, uncommitted migration leaving `feedback_reports`
missing in the shared local test DB — not caused by this work). `test/i18n/locale_completeness_test.rb` —
`billie_tax` passes in all 6 languages; 3 unrelated pre-existing failures (feedback/modules/receivables zh-CN,
not this work). `standardrb` on every new/changed file — the only violations are on pre-existing lines this
session did not touch.

Commits: 5380af75 (confidence-tier fix) · 221f7172 (Tax Filing) · b69e46b1 (Tax Advisor + coming-soon cleanup).

Deployed: committed to `main`; Development auto-deploys from committed `main` via `ops/dev-update.sh`, but at
the time this pass ended the deploy pipeline was mid-failure on a TypeScript error in `clients/universal/src/App.tsx`
from another session's unrelated, already-claimed commit (`a6cf610e`, Financial Data Hub) — that session had
already re-claimed `App.tsx` and was actively fixing it, so no action was taken here. This work had not yet been
verified live on Development when this pass ended; it is tested and committed, not yet confirmed deployed/operational.

Production: not touched. No explicit owner authorization for a Production release was given during this pass.
