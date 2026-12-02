# Tax Department

Status: website and apps, 2026-12-02 (catalog version 7). Owner session `claude-ebdfd0-tax`. Final development release:
dedicated Tax tables, Billie in Tax (pages, apps, command bar), native app pages, Tax Advisor / Tax Filing coming soon.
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
| `tax_advisor` | Tax Advisor | `/app/tax/advisor` | Coming soon (placeholder page, no tabs) |
| `tax_filing` | Tax Filing | `/app/tax/filing` | Coming soon (placeholder page, no tabs) |

- All six default to hidden (`default_sidebar_visible: false`): Tax is not enabled in the sidebar for new accounts;
  Financial Overview and AI Insight stay the defaults. Each module is shown/hidden independently in the Feature Library.
- No module is region-gated. Jurisdiction differences are resolved inside the pages (knowledge and rule packs).
- `tax_preparation` keeps its id, so saved sidebar choices survive. The five new ids were reserved before in
  `planned_modules`; the remaining reserved ids (`tax_income_expenses`, …) are tabs, never sidebar entries.
- Routes live in `config/routes/tax.rb`, appended by `config/initializers/tax_department.rb`.
- Apps: `available` with native pages (destinations `taxOverview` … `taxFiling`). See "Cross-platform" below.
- Tax Advisor and Tax Filing stay `available` (so they can be shown/hidden like the others) and render a Coming soon page:
  what is planned, what is not done today, links to what works now. No invitations, sharing, payments or filing exist.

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
TaxRuleVersion (rule packs), TaxCalculation (assessment snapshots), TaxScenario, TaxLearningEvent, proposals) live in one
versioned, format-numbered JSON document per account (`Tax::Workspace`), stored in dedicated tables (migration
`20261203120000_create_tax_domain`):

| Table | Role |
| --- | --- |
| `tax_workspaces` | one row per account (unique `user_id`, FK cascade): current document, revision, SHA-256 document digest, chain digest |
| `tax_workspace_revisions` | append-only history (rows are read-only): revision, action, origin (`app` / `migration` / `restore`), document, document digest, parent chain digest, chain digest; unique (workspace, revision); FK cascade to the workspace and the user |

- Integrity and audit: the document digest is SHA-256 over canonical JSON (keys sorted), so it survives jsonb key order;
  `chain = SHA-256(parent_chain + ":" + digest)`. `Tax::WorkspaceStore#verify` detects a rewritten, missing or out-of-order
  revision and a current row that does not match the newest revision. The document also keeps its own audit trail.
- Concurrency: writes take a row lock on the user and accept `expected_revision`; a stale tab or app gets a conflict (409 in
  the APIs) instead of overwriting.
- Rollback: `restore!(n)` saves an older document as a new revision (nothing is rewritten). The migration is additive: it
  COPIES the interim `finance_insights` rows of kind `tax_workspace` (same revision numbers and timestamps, origin
  `migration`) and leaves them in place, so rolling the migration back loses nothing. A later reviewed migration may delete
  the interim rows after reconciliation.
- Checks: `bin/rails tax:storage:reconcile` (interim rows vs dedicated tables, per account) and `bin/rails tax:storage:verify`
  (digests and chains). Read-only; output has counts and account ids only.
- Deletion: "Delete my financial data" (`Finance::DataDeletion::MODELS`) and account deletion (FK cascade) remove both tables.
- Tenant isolation: every read and write is scoped to the signed-in user; transactions are looked up among the person's own
  live records.
- Backend portability (future Python backend): the document is plain JSON with a format number; digests use canonical
  JSON; the rule packs, fact catalog, fixtures and Billie contracts are language-neutral files.

The ledger is never duplicated: mappings are keyed by transaction id and store a fingerprint (date, amount, kind,
category). When the transaction changes, the mapping becomes `needs_review` and stops counting until re-confirmed.
Only `confirmed` mappings count; payments linked to a transaction are counted once.

## Billie in Tax

`Tax::Assistant` is the one entry point for the Tax pages (panel on all six pages; `POST /app/tax/ask`,
`/app/tax/assistant/:id/confirm|dismiss`), the apps (`POST /api/client/v1/tax/assistant`, `…/:id/confirm`) and the command
bar (`tax.ask`, `tax.profile.update`, `tax.transactions.review`, `tax.scenario.create` in `BillieCommand::Registry`).

- Natural Language to Answer: estimate, payments and monthly reserve, calculation steps with official sources, estimated-
  payment deadlines, missing information, deductions/credits to consider, readiness; advisor/filing questions explain they
  are coming soon. Answers come from `Tax::Assessment` (System 0), never write, and always carry the estimate disclaimer.
- Natural Language to Action: profile facts, transaction tax-treatment reviews and planning scenarios become a pending
  proposal (`Tax::Proposals`, actions `profile.update` / `transaction.review` / `scenario.create`). The person edits values
  and unticks items; confirmation re-validates everything (fact catalog, tax classes, scenario types). A what-if is answered
  immediately and saved only on confirmation. Ambiguous requests get a clarifying question.
- Command bar: the same operations with the standard preview → confirm → undo (undo restores the previous workspace
  revision only while nothing else changed). Edits of individual values happen on the Tax pages (the command bar's editable
  preview is specific to account batches).
- AI: optional and per request. With consent, the existing System 2 extractor adds facts to a proposal and
  `Tax::Language::AiAnswerer` (shared BAIE gateway, task `insights`) adds a labelled explanation built only from the
  computed answer (no records, names or identifiers). Without consent nothing is sent. No separate AI connection system.

## Calculation and explainability

`Tax::Assessment` returns status (`estimate` / `conditional` / `incomplete` / `unsupported`), inputs with provenance and
status, the rule pack id/version and sources, assumptions, missing facts, components not calculated, professional-review
reasons, steps (each with its official source URL) and the payment position (paid, withholding, remaining, monthly
reserve, installments). Export snapshots it into the workspace (`calculations`). Unknown is never zero: pages show
"Unknown" and status "incomplete" until the needed facts exist.

## Security and privacy

- Every query is scoped to `current_user`; transactions/receipts are looked up through the user's associations (404 otherwise).
- No external actions: Tax Advisor and Tax Filing are coming-soon placeholders; nothing is shared with anyone, no
  invitation, filing or payment exists, and no advisor is described as verified.
- Every client API route is covered by the session-revocation check (test/integration/session_revocation_test.rb).
- No SSN/TIN is collected. Natural-language text sent to AI only with per-request consent and after the
  account-number/credential check; records and documents are never sent by the Tax pages.
- Exports neutralize spreadsheet formulas and are labelled "UNOFFICIAL WORKPAPER".

## Cross-platform

The apps (`clients/universal`) have native Tax pages (`src/pages/tax`), not a redirect:

- Data: `GET /api/client/v1/tax` returns `tax-snapshot/1` (profile facts with status/provenance, questions, assessment with
  sourced steps, the calculator inputs, ledger summary, transactions to review, scenarios, obligations, payments, documents,
  readiness, coverage, history). Writes (`tax/facts`, `tax/mappings`, `tax/scenarios`) take the revision the app showed.
- Offline: the last snapshot per account and tax year is cached in the account's own SQLite `settings` (no migration).
  Offline, the cached snapshot shows with its last-updated time; the TypeScript engine (`packages/tax-knowledge/src`,
  identical to the Ruby engine on the reference cases) keeps local calculation and the what-if working; writes, Billie, AI
  and updated tax information say they need an internet connection.
- Network: `src/services/tax/api.ts` is the only Tax network file (reviewed exception in `test/privacy.test.ts`); it never
  sends device ledger data.
- Tax Advisor / Tax Filing: Coming soon pages in the app too.
- The command bar's desktop runtime does not execute `tax.*` (they are web-only in `platforms.json`); the native pages and
  their Billie panel cover the app.

## Tests

- `test/services/tax/*`: reference calculation cases (independent implementation), rule pack integrity, effective-date
  change, language evaluation with precision/recall/intent floors, profile rules, proposals, questions; storage: migration
  copy and reconciliation, digests and hash chain (tamper, gap), restore, read-only revisions, deletion, isolation, stale
  revision; assistant: every answer topic, unsupported jurisdiction, proposals with edits/deselection/re-validation,
  transaction review isolation, scenarios, clarification, AI only with consent.
- `test/integration/finance_tax_department_test.rb`: every page and tab in every language, old URL, independence from AI
  Insight, Billie panel on every page, JSON answers never write, proposal confirm/dismiss with edits, no-script fallback,
  mapping and change detection, payment de-duplication, export, coming-soon pages without forms or write endpoints,
  isolation, stale form.
- `test/integration/client_api_tax_test.rb`, `client_api_tax_assistant_test.rb`: app API contract, auth, locale, 409/422/404.
- `test/services/billie_command/tax_commands_test.rb`: tax.* through the real gateway (System 2 mocked): preview, confirm,
  undo, undo conflict, isolation, a surface without Tax links.
- `clients/universal/test/tax/*`: snapshot parsing, offline cache per account, TS engine vs server, every native page,
  offline mode, Billie consent and editable proposals; catalog, sidebar, Feature Library and privacy suites.
