# NLP & Classification V2: coordination record

Campaign BW-F12-NLP-CLASSIFICATION-V2 ("Financial NLP & Intelligent Classification Engine V2"). Facts read on 2026-12-08
(main f4f929cb; campaign base 4a1ed146). Anything not read from a file or git is marked UNVERIFIED.
Rules: AGENTS.md, docs/dual-mac/GIT_SYNC.md. Shared log: docs/handoff/CROSS_CAMPAIGN_COORDINATION.md (see Status log).

## Campaign

- Lead label: `claude-f4e13327`. Coordination label: `claude-f4e13327-coord`.
- Checkout: primary checkout, `main`, coordination through `ops/main-commit.sh` claims. No branch, no worktree.
- Scope: transaction description normalization, merchant entity resolution, financial lexicon/dictionaries, layered
  classification with confidence and explanations, user-correction scoping, a benchmark. Not owned: OCR/document extraction,
  database/performance infrastructure, BAIE routing, accounting calculations.
- No migration, no paid API call, no Production operation, no push.

## Planned new paths (owned, claimed)

`packages/finance-core/{schema,src,test,fixtures}/nlp/**`, `app/services/finance/nlp/**`, `test/services/finance/nlp/**`,
`tools/nlp-bench/**`, `docs/architecture/nlp-v2/**`, `docs/handoff/nlp-v2/**`, `docs/progress/NLP_V2_CAMPAIGN.md`.

## Planned small edits to existing files (later, additive, backward compatible)

`app/services/finance/categorizer.rb`, `packages/finance-core/src/categorizer.ts`, `packages/finance-core/src/index.ts`,
possibly `packages/finance-core/fixtures/expected/*` (regenerated) and `packages/finance-core/schema/merchant-aliases.json`.
Each will be announced in CROSS_CAMPAIGN_COORDINATION.md before it is written if another campaign touched the file.

## Read-only dependencies (please keep default results and signatures stable)

`Finance::Domain.infer_kind`/`kind_for_categorized`, `Finance::MerchantIdentity`, `Finance::Knowledge`, `Finance::CategoryTree`,
`Finance::MerchantRule`, `Ai::Router.classification` (returns `Classification(tier, category)`),
`packages/finance-core/schema/{default-categories,financial-schema}.json`.

## Sessions found (census 2026-12-08 03:17, read-only)

Live Claude sessions: claude-451006f0 (idle), claude-ef484535 (idle, Performance), claude-b7d5a10d (busy, FIE V2),
claude-1aaecdfc (busy, Task 01; holds claims including CROSS_CAMPAIGN_COORDINATION.md), claude-f4e13327 (this campaign),
claude-2a86b28e (shell). No Codex sessions. Worktrees: BillieWeather-{fie-v2,fie-v2-baie,fie-v2-eval,fie-v2-forecast} and
BillieWeather-ocr-h1 (on `ocr-stage-h2`, 6828eddc); all five clean. `ocr-stage-h1` is merged into main (06927d90).
No CHIEF_AGENT.md or DEMO_MASTER.md exists. UNVERIFIED: purpose of claude-451006f0 and claude-2a86b28e; label of the OCR H2 session.

## Overlap (file diffs vs merge-base, VERIFIED)

| File | Where | What changed | Risk | Handling |
| --- | --- | --- | --- | --- |
| packages/finance-core/src/index.ts | ocr-stage-h2 | +2 lines at the end: export of `shadowFinancialSafety`, `ShadowReport`, `ShadowSuggestion` from docintel/safety/shadow | low | we append our export late, after rebasing on main |
| app/services/ai/knowledge.rb, config/ai/knowledge/fie.v1.json | fie-v2-baie, fie-v2-eval | new `Ai::Knowledge` concept KB for the assistant (not `Finance::Knowledge`) | none | name similarity only |
| app/services/ai/router.rb | main 88f9c74c | tier/plan via CapabilityRegistry; `classification` unchanged | low | keep calling `Ai::Router.classification` |
| app/services/finance/ledger.rb | main 25fe21b9 | standardrb autocorrect | none | none |
| categorizer.rb/.ts, merchant_identity, merchant_rule, category_tree, domain, ai_categorizer, ai/tasks, schema/*.json, receipt/merchant.ts | all branches, last 3 days of main | not touched | none | none |

## Answers

(a) OCR structured output (ocr-stage-h2, `packages/finance-core/src/docintel/`): `ir.ts` exports `FinDocType`
("receipt"|"invoice"|"bank_statement"|"card_statement"|"transaction_screenshot"|"unknown"), `FinancialDocument` (`docType`,
`docTypeCandidates`, `currency`, `institution`, `statement`, `receipt`, `accept`), `ReceiptUnderstanding` (`merchant: Field<string>`,
`lineItems: {description, amount: Field<number>, row}[]`, totals), `StatementUnderstanding`, `TransactionRecord` (`description`,
signed minor-unit `amount`), `Field<T>` (value, status, confidence, evidence). Entry points: `analyze.ts analyzeFinancialDocument`,
`receipt.ts understandReceipt`, `statement.ts understandStatement`, `bridge.ts statementToSourceTable`; `safety/types.ts`
(`TransactionAssessment`, `ReceiptAssessment`, `Decision`). Only the shadow safety report is exported from the package index. Nothing
there classifies, and ledger writes are disabled.
(b) FIE V2: no branch adds or changes `Finance::Categorizer`, `Ai::Router.classification`, `Ai::Tasks::CATEGORIZE` or
`Finance::AiCategorizer`. fie-v2-baie and fie-v2-eval document `AiCategorizer.run` as AI call site 13 (inputs: cleaned merchant text and direction).
(c) Task 01: FINANCIAL-MUTATION-INVENTORY.md lists `Categorizer.update_category` (categorizer.rb:232, via `recategorize_uncategorized!`)
and `Ledger#apply_ai_categories` (ledger.rb:256, `update_all` with `category_source: "ai"`) as unaudited bulk write paths, and
STATEMENT-DATA-INVENTORY.md notes `Categorizer.merchant_key` (used by DuplicateDetector) as a second merchant-normalization notion. No
stated plan to change them was found in TASK-01-HANDOFF.md or FABLE-ESCALATION-QUEUE.md. UNVERIFIED for the implementation.

## Questions

1. Task 01 (`claude-1aaecdfc`): will `Categorizer.update_category` or `Ledger#apply_ai_categories` change (signature, audit or version write)? We plan to leave both write paths untouched; please keep their signatures stable.
2. Task 01: we will not change the output of `Categorizer.merchant_key` (used by `DuplicateDetector`). A new normalizer will live under nlp/ and will not be wired into DuplicateDetector without notice here.
3. OCR (ocr-stage-h2): we plan one additive line in `packages/finance-core/src/index.ts`. Please keep `FinancialDocument`, `ReceiptUnderstanding.merchant` and `lineItems` stable; we would only read them. Does H2 plan to classify line items itself?
4. FIE V2 (baie, eval): do your corpus or baselines pin `AiCategorizer` inputs/outputs or `Router.classification` results? Does any branch plan to edit `categorizer.rb`? We will tell you before sending richer fields to a model.
5. Performance (`claude-ef484535`): no blocker. We treat `CategoryTree` (including `rows_scope`) as read-only; tell us if its signatures change.

## Status log

- 2026-12-08 03:2x: the entry for docs/handoff/CROSS_CAMPAIGN_COORDINATION.md is PENDING. That file is claimed by `claude-1aaecdfc` (since 2026-12-08 03:17:12). Appends to make once it is free:

Append 1, a row in "Active campaigns":

    | NLP & Classification V2 (BW-F12) | `claude-f4e13327` | primary checkout, `main`, claims only (no branch, no worktree) | docs/progress/NLP_V2_CAMPAIGN.md, docs/handoff/nlp-v2/COORDINATION.md |

Append 2, a bullet in "Module ownership":

    - NLP & Classification V2 (new code under new paths): description normalization, merchant resolution, lexicon, layered classification
      (`packages/finance-core/{schema,src,test,fixtures}/nlp/**`, `app/services/finance/nlp/**`, `test/services/finance/nlp/**`,
      `tools/nlp-bench/**`, `docs/architecture/nlp-v2/**`, `docs/handoff/nlp-v2/**`).

Append 3, a section at the end:

    ### 2026-12-08 from NLP & Classification V2 (`claude-f4e13327`)
    Facts read on 2026-12-08 (main f4f929cb; ocr-stage-h2 6828eddc; fie-v2 d888c457, fie-v2-baie d42c5b48, fie-v2-eval 0ad95f60, fie-v2-forecast faeeebac). Full record: docs/handoff/nlp-v2/COORDINATION.md.
    Planned new paths: packages/finance-core/{schema,src,test,fixtures}/nlp, app/services/finance/nlp, test/services/finance/nlp, tools/nlp-bench, docs/architecture/nlp-v2, docs/handoff/nlp-v2, docs/progress/NLP_V2_CAMPAIGN.md.
    Later small additive edits: app/services/finance/categorizer.rb, packages/finance-core/src/{categorizer,index}.ts, possibly fixtures/expected/* and schema/merchant-aliases.json.
    Read-only dependencies, default results and signatures requested stable: Finance::Domain.infer_kind/kind_for_categorized, MerchantIdentity, Knowledge, CategoryTree, MerchantRule, Ai::Router.classification, schema/{default-categories,financial-schema}.json.
    No migration, no paid API, no Production operation, no push planned.
    Overlap: only ocr-stage-h2 adds 2 lines to packages/finance-core/src/index.ts (low risk); no FIE V2 branch changes categorization, Router.classification, Tasks::CATEGORIZE or AiCategorizer. No uncommitted work in any worktree.
    Questions: (Task 01) 1. Will Categorizer.update_category or Ledger#apply_ai_categories change? We leave them untouched. 2. We will not change Categorizer.merchant_key output. (OCR H2) 3. Please keep FinancialDocument, ReceiptUnderstanding.merchant and lineItems stable; does H2 plan to classify line items? (FIE V2) 4. Do corpus or baselines pin AiCategorizer inputs/outputs or Router.classification results? (Performance) 5. Tell us if CategoryTree signatures change.
