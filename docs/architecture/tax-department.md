# Tax Department

Status: implemented on the website 2026-12-02 (catalog version 7). Owner session `claude-ebdfd0-tax`.
Progress log and decisions: [docs/progress/TAX_DEPARTMENT.md](../progress/TAX_DEPARTMENT.md).
Research: [tax-competitive-matrix.md](../research/tax-competitive-matrix.md), [tax-official-rules.md](../research/tax-official-rules.md).

## Navigation

Tax is an independent catalog group (`tax`) with six modules. AI Insight stays in Overview & Intelligence.

| Module id | Page | URL | Tabs |
| --- | --- | --- | --- |
| `tax_overview` | Tax Overview | `/app/tax/overview` | Overview · Obligations · Payments |
| `tax_profile` | Tax Profile | `/app/tax/profile` | Profile · Income Sources · Business & Assets · History |
| `tax_planning` | Tax Planning | `/app/tax/planning` | Forecast · Opportunities · Scenarios |
| `tax_preparation` | Tax Preparation | `/app/tax` (original URL; `/app/tax/preparation` redirects) | Income & Expenses · Deductions & Credits · Documents · Review & Export |
| `tax_advisor` | Tax Advisor | `/app/tax/advisor` | My Advisors · Review Requests · Shared Records · Permissions |
| `tax_filing` | Tax Filing | `/app/tax/filing` | Filing Readiness · Return Preview · Filing Methods · Filing History |

- All six default to hidden (`default_sidebar_visible: false`): Tax is not enabled in the sidebar for new accounts;
  Financial Overview and AI Insight stay the defaults. Each module is shown/hidden independently in the Feature Library.
- No module is region-gated. Jurisdiction differences are resolved inside the pages (knowledge and rule packs).
- `tax_preparation` keeps its id, so saved sidebar choices survive. The five new ids were reserved before in
  `planned_modules`; the remaining reserved ids (`tax_income_expenses`, …) are tabs, never sidebar entries.
- Routes live in `config/routes/tax.rb`, appended by `config/initializers/tax_department.rb`.
- Apps (macOS/Windows/iOS/Android): `unsupported` in this release — the Feature Library shows "Not in the app yet" with
  "Open on the website", like Forecast. See "Cross-platform" below.

## Independence from AI Insight

AI Insight has no Tax tab or Tax workspace. Tax pages work when AI Insight is hidden and vice versa (tested). The
legacy AI tax checklist (`Finance::InsightGenerator` kind `tax`) is kept inside Tax Preparation › Review & Export,
together with the original record checklist and the FX evidence download. The general AI Insight analysis keeps its short
`tax_preparation` checklist section (a summary, not a workspace).

## Layers (code)

```
packages/tax-knowledge/            language-neutral contract (JSON)
  knowledge/facts.json             fact catalog: keys, types, dimensions, consequential, relevant_when
  knowledge/jurisdictions.json     jurisdictions, official authority, which verified packs calculate
  rules/us-federal-individual-YYYY.json   versioned rule packs with sources, retrieval dates, coverage
  fixtures/                        independent reference calculator + cases, labelled language cases
app/services/tax/                  Rails implementation of the contract
  knowledge.rb                     loads the package (System 0 data)
  profile.rb, questions.rb, proposals.rb   adaptive profile: provenance, contradictions, confirmation, follow-ups
  language/interpreter.rb          deterministic NL intent + fact extraction (EN/ZH)
  language/ai_extractor.rb         optional BAIE System 2 extraction (Ai::Tasks::COMMAND), consent-gated
  transaction_mapping.rb, ledger.rb   tax treatment of ledger transactions (no ledger copy)
  calculator.rb                    deterministic BigDecimal engine (System 0)
  assessment.rb                    inputs + provenance + status + steps + payment position
  planning.rb, readiness.rb, workpaper.rb, advisors.rb
app/models/tax/                    workspace document + revision storage
app/controllers/finance/tax_*      six pages; concerns/finance/tax_workspace_context.rb
```

### Knowledge vs rules vs calculation vs facts

1. Official knowledge: `jurisdictions.json` (authority links) and the `sources` of each rule pack.
2. Structured rules: rule packs (`parameters`), each with jurisdiction, tax year, effective dates, version,
   verification status (`verified_official_source` only when every figure was read on an official page), review
   status (`not_professionally_reviewed` — nothing claims a review that did not happen), and coverage
   (`calculated` / `explained_not_calculated` / `unsupported`).
3. Deterministic calculation: `Tax::Calculator`, only for what the pack lists as `calculated`.
4. User facts: the Tax Profile (workspace `facts`), with status and provenance.
5. Evidence: workspace `documents` linked to receipts; mappings carry the transaction fingerprint.
6. Learning signals: workspace `learning` (personal only).

Knowledge availability is never confused with calculation support: a known jurisdiction without a verified pack shows
status `unsupported` with its official authority link, never a number.

Adding a jurisdiction or year: add a rule pack with official sources (and reference cases from an independent
implementation), list its family in `jurisdictions.json`, extend `Tax::Calculator` only if the pack needs a new kind of
step. Legal rules change only through reviewed edits to these files — never from user feedback or model output.

### Coverage today (verified 2026-12-02, IRS/SSA sources)

US federal individual, tax years 2025 and 2026: ordinary income tax brackets (4 filing statuses), standard deduction
(+ aged/blind), self-employment tax (wage base, 92.35%, $400 floor), deduction for half of SE tax, Additional Medicare Tax
on SE income (2025 only; 2026 thresholds not re-verified), 1040-ES due dates, $1,000 threshold and safe harbor
(90% / 100% / 110%). Explained only: QBI, itemized deductions, credits, capital gains, AMT, NIIT. Unsupported: state and
local tax. Everything else: knowledge only.

## BAIE integration

| Layer | Tax use |
| --- | --- |
| System 0 | rule packs, `Tax::Calculator`, validation (`Profile.coerce`), readiness, safe harbor — all deterministic |
| System 1 | `Tax::TransactionMapping.suggest` (category/kind rules + learned personal rules, with confidence), multi-label classification (`Profile#classifications`), intent detection |
| System 2 | `Tax::Language::AiExtractor` via `Ai::Gateway` task `command` (routed by the existing BAIE layer configuration); schema-constrained; consent per request; `ProviderPrivacy` check; output re-validated and turned into a proposal |
| System 3 | reserved for complex planning narratives (`advanced_insights`); the existing AI tax checklist uses it. No new System 3 calls were added. |

No separate AI engine, no new credentials, no developer AI Connections on the website. Final amounts never come from a model.

## Data architecture

Logical entities (TaxSubject, TaxProfile, TaxIncomeSource (facts + classifications), TaxTransactionMapping, TaxDeduction /
TaxCredit (mapping treatments + opportunities), TaxObligation, TaxPayment, TaxDocument/TaxEvidence, TaxKnowledgeSource /
TaxRuleVersion (rule packs), TaxCalculation (assessment snapshots), TaxScenario, TaxReview, TaxAdvisorAccess (grants),
TaxFilingRecord, TaxLearningEvent) live in one versioned workspace document per account (`Tax::Workspace`).

Storage (decision D1): append-only revisions in `finance_insights` with kind `tax_workspace` (`Tax::WorkspaceRevision`),
because `db/schema.rb` was claimed by another session during this work. All existing `finance_insights` queries are
kind-scoped (verified), account deletion cascades, at most 200 revisions are kept. No migration was needed, so no
production schema change is pending. Moving to dedicated tables later replaces only `Tax::WorkspaceRevision` and
`Tax::WorkspaceStore`. Writes take a row lock on the user and accept an `expected_revision`, so a stale tab gets a
conflict instead of overwriting.

The ledger is never duplicated: mappings are keyed by transaction id and store a fingerprint (date, amount, kind,
category). When the transaction changes, the mapping becomes `needs_review` and stops counting until re-confirmed.
Only `confirmed` mappings count; payments linked to a transaction are counted once.

## Calculation and explainability

`Tax::Assessment` returns status (`estimate` / `conditional` / `incomplete` / `unsupported`), inputs with provenance and
status, the rule pack id/version and sources, assumptions, missing facts, components not calculated, professional-review
reasons, steps (each with its official source URL) and the payment position (paid, withholding, remaining, monthly
reserve, installments). Export snapshots it into the workspace (`calculations`). Unknown is never zero: pages show
"Unknown" and status "incomplete" until the needed facts exist.

## Security and privacy

- Every query is scoped to `current_user`; transactions/receipts are looked up through the user's associations (404 otherwise).
- Advisor access: explicit consent per grant, scopes, tax years, expiry (1–365 days), revocation, audit; packages contain
  only granted scopes and are refused when revoked/expired or for another subject/year. Advisors are always "not verified".
- No external actions: no invitations sent, no filing, no payments. Native e-file is listed and disabled; filing records
  are labelled "reported by you"; confirmation numbers keep only the last four characters.
- No SSN/TIN is collected. Natural-language text sent to AI only with per-request consent and after the
  account-number/credential check; records and documents are never sent by the Tax pages.
- Exports neutralize spreadsheet formulas and are labelled "UNOFFICIAL WORKPAPER".

## Cross-platform

The domain contract (fact catalog, jurisdictions, rule packs, fixtures) is JSON so the native clients can implement the
same logic (as finance-core does for receipts). The native Tax pages are not built in this release; the catalog marks
them `unsupported` on the app surface, which opens them on the website. Next step: a TypeScript port of
`Tax::Calculator`/`Assessment` in `packages/tax-knowledge/src` replaying `calculation-cases.json`, then native pages.

## Tests

- `test/services/tax/*`: reference calculation cases (independent implementation), rule pack integrity, effective-date
  change, language evaluation with precision/recall/intent floors, profile rules, proposals, questions, store revisions,
  conflicts, deletion, tenant isolation.
- `test/integration/finance_tax_department_test.rb`: every page and tab renders (missing translations raise), old URL and
  redirect, independence from AI Insight, NL → proposal → confirmation → estimate, manual edits and history, mapping and
  change detection, payment de-duplication, export, advisor consent/scope/revocation/expiry/audit, filing gates, isolation,
  stale-form conflict.
- Catalog/sidebar suites on both surfaces updated for catalog version 7.
