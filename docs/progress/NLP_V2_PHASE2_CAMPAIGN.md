# NLP V2 Phase II: campaign task registry (BW-F12 Phase II)

Inherited from `claude-f4e13327` (Phase I, closed; ledger `docs/progress/NLP_V2_CAMPAIGN.md`). Phase II is led by
`claude-fccdda19` (Opus) in the primary checkout on `main` through claims; coordination label `claude-fccdda19-coord`.
This file is the restart-safe registry. A new session reads it first, then `docs/handoff/nlp-v2/INTEGRATION-HANDOFF.md`
and `docs/architecture/nlp-v2/README.md`. Facts below were read from the repository on 2026-12-08 (HEAD f2ddf009,
79 commits ahead of origin/main). Anything not read is marked UNVERIFIED.

## Ground rules (binding)

- `main` only; no branch, no worktree; claims before edits; commit own paths through `ops/main-commit.sh`.
- No push, no deploy, no migration without a claim of `db/schema.rb` / the SQLite migrations dir and an owner instruction.
- No paid model call, no real financial data in the repository, no fabricated real-data results.
- `tools/nlp-bench/corpus/heldout.jsonl` is not read by whoever changes the engine or lexicon; figures only
  (`tools/nlp-bench/run.sh --set heldout`, no `--errors`). If it is inspected, record it in `tools/nlp-bench/RESULTS.md`
  and treat it as a development set from then on.
- Environment: this Mac has no Development runtime (`ops/dev-update.sh status`: agent not loaded; :3000/:8100 down).
  Node is pinned: `mise exec node@24.15.0 -- ...`. Rails tests need a local test database and Redis (see A1).
- Category stays separate from accounting treatment (`semantics.json` decides what leaves totals; categories do not).

## Status vocabulary

Queued, Ready (dependencies met, files free), In progress, Under review, Testing, Completed, Blocked, Deferred, Superseded.

## Workstreams (owner text)

A engineering recovery and integration. B independent financial-semantics audit. C real-data evaluation framework.
D lexicon and merchant expansion. E L4 AI adapter. The owner's text for **E was cut off** when delivered; only
"L4 AI adapter on the existing BAIE architecture, confidence-aware escalation, structured responses, deterministic-first"
is known. The remainder is UNVERIFIED; E tasks stay Queued until the lead obtains the full text (task E0).

## Task table

Model column is the suggested model. File ownership lists paths to claim. "Phase I" commits: e9df5715, bb61c033, 920dce5f,
2379b62b, dc45d1e9, 1eec4f3c, 0118e215.

### A. Engineering recovery and integration

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A1 | Environment and baseline: verify Phase I commits are on `main` and intact; get the Rails test env working (Redis, yarn/node), record exact commands; baseline of Rails `test/services/finance`, `test/models`, client vitest, `tsc` | Owner A; handoff "Verification to repeat" | P0 | Haiku | Haiku A-env/baseline (running) | none | none (read-only; notes only to this file via lead) | In progress | baseline outputs recorded here | - | Redis/yarn env; no local test DB (see OCR D-6) |
| A2 | Full Rails suite and full client/finance-core suites on current HEAD; classify failures as NLP, other-campaign or env | Owner A | P0 | Haiku | - | A1 | none | Queued | `bin/rails test`; `npx vitest run` (Node 24.15.0) | - | A1 |
| A3 | TS/Ruby parity: re-run parity fixture both sides; confirm `fixtures/nlp/engine-cases.json` still replays (1178+14 cases) | Owner A | P0 | Haiku | - | A1 | none | Queued | `test/nlp/*`, `test/services/finance/nlp/parity_test.rb` | - | A1 |
| A4 | Regression triage for changes from other campaigns that touch NLP-adjacent files (`categorizer.rb/.ts`, `merchant_rule.rb`, `category_tree`, `schema/default-categories.json`, `receipt/merchant.ts`, OCR H3-H10 docintel, Task 01 mutation paths) | Owner A; CROSS_CAMPAIGN | P1 | Sonnet | - | A2 | none (report) | Queued | git log/diff since 0118e215 | - | A2 |
| A5 | `nlp: false` rollback check on both platforms: keyword-list behaviour restored exactly; expected fixtures regenerate identical | Owner A; handoff "Turning it off" | P1 | Sonnet | - | A1 | none unless fixtures regenerate (then `packages/finance-core/fixtures/expected/*`) | Queued | existing categorizer tests with `nlp:false`; `generate_expected.rb` diff-clean | - | A1 |
| A6 | Coordination records: append NLP entry and Phase II lead announcement to CROSS_CAMPAIGN_COORDINATION.md; keep `COORDINATION.md` status log current | Owner A; COORDINATION.md "pending" | P1 | Sonnet | claude-fccdda19-coord | none | `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md`, `docs/handoff/nlp-v2/COORDINATION.md` | Completed (with this commit) | - | this registry commit | - |
| A7 | GitHub sync only under the push policy (docs/dual-mac/GIT_SYNC.md): needs owner instruction and the Render Auto-Deploy check, which this Mac cannot do (OCR D-1, NLP OD-9) | Owner A; OD-9 | P3 | Opus | lead | owner instruction | none | Blocked | - | - | Owner instruction; Render check |
| A8 | Reconcile rule count: Phase I report says 34 accounting rules; `schema/nlp/semantics.json` holds 25 `rules` entries (UNVERIFIED which 34 the report counts: perhaps with sub-rules, refund markers or per-region rules). Settle the audit scope before B1 | Report section C vs file | P1 | Haiku | - | none | none | Ready | script counting rules and `any` phrases | - | - |

### B. Independent financial-semantics audit

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| B1 | Independent audit of every accounting rule in `semantics.json` (transfers, card payments, ATM/cash, brokerage, investment, wallet top-ups, loans/mortgage, refunds, payroll, tax refunds, fees, P2P, FX, sign conventions, business expense, tax-review flags), rule by rule, with counter-examples | Owner B; handoff follow-up 2; report "semantic review" | P0 | Opus (medium) | claude-fccdda19-sem | A8 helpful | `docs/architecture/nlp-v2/SEMANTICS-AUDIT.md` | Completed | regression tests in engine.test.ts, Ruby integration test, ledger.test.ts, domain_contract_test.rb | 05218b59, 748e52a9, c13247b3 | Owner decisions OD-S1..OD-S8 (SEMANTICS-AUDIT.md) |
| B2 | Downstream impact: income/expense totals, net worth, budgets, recurring detection, forecasts, tax review for every semantic that moves a line out of totals (`Finance::Domain.infer_kind`, `kind_for_categorized`, `RecurringDetector`, `CashFlowForecast`, budget engine, tax department) | Owner B | P0 | Opus (medium) | claude-fccdda19-sem | B1 | `docs/architecture/nlp-v2/SEMANTICS-AUDIT.md` (Downstream impact) | Completed | trace tests per movement kind | c13247b3 | OD-S1..OD-S8 |
| B3 | Keep category separate from accounting treatment: list every place a category key implies treatment (totals exclusion by transfer subtree, tax-review flag by Business category) and propose an explicit field or mapping; no change before owner decision | Owner B; semantics.json comment | P1 | Opus | - | B1 | audit file; proposal only | Ready | - | - | B1 done; starting point: SEMANTICS-AUDIT.md "Comparisons of category names with root names" and 748e52a9 |
| B4 | Sign-convention matrix: asset vs liability accounts, `dir` in/out, refund of purchase vs refund of fee, credit-card payment from each side, reversed OCR signs | Owner B | P1 | Sonnet | - | B1 | tests under `packages/finance-core/test/nlp/` and `test/services/finance/nlp/` (claim) | Ready | parity maintained | - | - |
| B5 | Fixes accepted from the audit: lexicon/semantic edits via ADR-001 process, both engines, regenerate parity fixture, re-run all three sets | Owner B | P1 | Sonnet (Opus review) | - | B1, owner OD-1 | `packages/finance-core/schema/nlp/semantics.json`, `src/nlp/classify.ts`, `app/services/finance/nlp/classify.rb`, `fixtures/nlp/engine-cases.json`, tests | In progress | lexicon 2026.12.2: parity fixture regenerated, bench dev/validation accuracy unchanged | 05218b59, 748e52a9 | Further fixes wait on OD-S1..OD-S8 |

### C. Real-data evaluation framework

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| C1 | Design: local-only, sanitized import format (description, amount sign, account type, owner label), dev/validation/held-out splits by a deterministic hash, per-language, per-institution and per-kind metrics; output aggregates only | Owner C; OD-5; handoff follow-up 5 | P1 | Opus | - | none | `tools/nlp-bench/REAL-DATA.md` | Completed | - | c4dac24a | - |
| C2 | Sanitizer tool: strips account numbers, names, references, exact amounts bucketing; refuses to write inside the repo; no network | Owner C | P1 | Sonnet | claude-fccdda19-eval | C1 | `tools/nlp-real-eval/` (not `tools/nlp-bench/real/`) | Completed | 45 tests on synthetic CSV only | c4dac24a | - |
| C3 | Runner extension: split handling, per-language/institution/kind tables; reads a local path via env var; `.gitignore` guard for real data | Owner C | P1 | Sonnet | claude-fccdda19-eval | C1, C2 | `tools/nlp-real-eval/` (reuses tools/nlp-bench metrics; existing bench untouched) | Completed | 45 tests on synthetic CSV only; no real-data result exists | c4dac24a | - |
| C4 | Calibration study plan: score vs observed accuracy by band; no result without data | Owner C; OD-5 | P2 | Sonnet | - | C3, owner data | docs only | Queued | - | - | Owner data (OD-5) |
| C5 | Per-language tables for ja/ko in the runner (duplicate of D6 scope) | Owner D | P2 | Sonnet | - | D6 | `tools/nlp-bench/` | Superseded by D6 | - | - | - |
| C6 | Real-data run and report | Owner C | P1 | Opus | - | C3, OD-5 | docs only | Blocked | aggregate-only | - | Owner data: owner-consented local data (OD-5). No result may be written until it exists |

### D. Lexicon and merchant expansion (US, CN, HK, TW, UK, EU, JP, KR)

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| D1 | Coverage inventory: merchants and descriptor styles per region against the 238 entities, 2975 names; gap list per region | Owner D | P1 | Sonnet | - | none | this row and the commit messages of D2-D5 | Done | counts before (entities/names): global 83/473, us 83/1164, cn 52/596, intl 20/747, terms 1543 phrases; after 2026.12.8: global 83/528, us 91/1993, cn 58/1283, hktw 25/354, jp 28/771, kr 31/481, intl 37/1639, terms 2676 phrases (kana 20 to 148, Hangul 23 to 271) | see git log | - |
| D2 | Merchant expansion US and CN (extend `merchants.us.json`, `merchants.cn.json`) | Owner D | P1 | Sonnet | - | D1 | `packages/finance-core/schema/nlp/merchants.us.json`, `merchants.cn.json` | Done (2026.12.3 US, 2026.12.4 CN) | validator, parity both sides, bench dev/validation unchanged in wrong and false positive | commits c7b0df05, a706bb72 | - |
| D3 | New region files HK and TW (traditional Chinese, wallets, local names) | Owner D | P1 | Sonnet | - | D1, D6 | new `merchants.hktw.json` (one file for Hong Kong, Macau and Taiwan), `manifest.json`, `processors.json`, both loaders | Done (2026.12.5) | validator, parity both sides | commit b97c3c98 | local bank descriptors (institutions.json) not done: need real statement wording, not invented; Octopus and EasyCard left as transit top-ups |
| D4 | UK and EU (retail, utilities, insurers, rail, charities; German/French/Spanish/Italian/Dutch terms) | Owner D | P1 | Sonnet | - | D1 | `merchants.intl.json`, `terms.json` (no separate uk/eu file: the intl layer already held them) | Done (2026.12.8) | validator, parity both sides, bench unchanged | commit 42ea00bc | SEPA direct-debit wording not done (semantics.json, needs a second reader) |
| D5 | JP and KR merchants, terms and wallets | Owner D | P1 | Sonnet | - | D1, D6 | new `merchants.jp.json`, `merchants.kr.json`, `terms.json`, `processors.json` | Done (2026.12.6 JP and terms, 2026.12.7 KR) | validator, parity both sides, bench unchanged | commits 774a1fed, 38626559 | native-speaker check still open (UNVERIFIED availability); bank descriptors (institutions.json) not done |
| D6 | Language-schema limitation: the bench corpus and labelling schema accept only `en`, `zh`, `mixed` for a case's language, so Japanese and Korean cases cannot be tagged. Backward-compatible fix: allow `ja`, `ko`, `zh-Hant`, `de`, `fr`, `es`, others as additional values; keep `en/zh/mixed` valid and keep existing corpora untouched; per-language metric tables default unknown values to "other". Verify where the schema lives first (UNVERIFIED: `tools/nlp-bench/LABELING.md`, `build-corpus.mjs`, score code; the lexicon manifest itself has no language enum) | Owner D | P1 | Sonnet | - | none | `tools/nlp-bench/LABELING.md`, scoring code, `build-corpus.mjs` (claim) | Done (ADR-007) | existing bench figures unchanged byte for byte on dev/validation; Rails finance 1229 tests, 0 failures; NLP vitest 139, 0 failures | 48973f91 | - |
| D7 | New dev/validation sets for new regions, written by an independent author; a new held-out for the expansion (never read by the lexicon author) | Owner D; RESULTS.md discipline | P1 | Sonnet (independent) | - | D6 | `tools/nlp-bench/corpus/` new files | Queued | bench run once on frozen lexicon | - | D2-D5 |
| D8 | Counterparty rules for person-to-person payments (needs storage for personal entries, a migration) | Handoff follow-up 3; OD-6 | P3 | Opus | - | owner OD-6, claim `db/schema.rb` | - | Deferred | - | - | OD-6; Task 01 coordination |

### E. L4 AI adapter (BAIE architecture)

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| E0 | Obtain the full owner text for workstream E (it was cut off) | Owner E | P0 | Opus (lead) | lead | none | none | Ready | - | - | Owner text still missing; E1/E2 proceeded on the visible text with assumptions A1-A9 recorded in ADR-008 |
| E1 | Design: deterministic-first escalation policy, disclosure, route, structured validation, score combination, cache, cost, fallback, flag, evaluation, FIE V2 compatibility | Owner E; handoff "FIE V2 / BAIE"; OD-8 | P1 | Opus | claude-fccdda19-l4 | E0 (assumed), FIE V2 coordination | `docs/architecture/nlp-v2/ADR-008-l4-model-adapter.md` (ADR-007 was taken by language detection) | Completed | - | 5d569cd5 | Owner decisions OD-L4-1..5 (ADR-008) for live use |
| E2 | Adapter core, mocked provider only: `Finance::Nlp::Escalation` (pure selection) and `Finance::Nlp::L4Adapter` (request in AiCategorizer's payload shape via Ai::Gateway/Tasks::CATEGORIZE, validation, cache, preview rows, apply via AiCategorizer.apply!); flag `BILLIE_NLP_L4` default off; not wired into controllers | Owner E | P1 | Opus | claude-fccdda19-l4 | E1 | `app/services/finance/nlp/{escalation,l4_adapter}.rb`, `test/services/finance/nlp/{escalation,l4_adapter}_test.rb` | Completed | 11 tests, MOCKED gateway; `test/services/finance` 1241 tests, 0 failures | 5d569cd5 | OD-L4-1 (enable, paid live calls), OD-L4-5 (UI wiring) |
| E3 | Untrusted-text safety (ADR-006) for model prompts and structured-output validation; no raw statement text beyond the existing policy | Owner E; SECURITY-REVIEW.md | P1 | Sonnet | - | E1 | tests | Ready | instruction-text rows never escalate and validation rejects off-enum/off-candidate answers (covered in E2 tests); remaining: an injection corpus through `L4Adapter.preview` with the MOCKED gateway, including adversarial model answers | - | - |
| E4 | Mocked-model systems in `tools/nlp-bench` measuring escalation rate, abstention reduction and wrong-proposal risk (spec: ADR-008, "Follow-up task (Sonnet)"); no paid call | OD-8 | P2 | Sonnet | claude-fccdda19-e4 | E2 | `tools/nlp-bench/{l4,l4sim,systems,run}.ts`, `packages/finance-core/fixtures/nlp-l4/l4-escalation-cases.json` (46 cases; moved from `fixtures/nlp/` because the lexicon owns that directory), `test/services/finance/nlp/escalation_parity_test.rb`, `clients/universal/test/nlpL4.test.ts` | Completed | MOCKED models only; dev and validation only (held-out not run); never-escalate violations 0; validation: 13.6% sent, oracle recovers 1.3% of gold lines, restriction blocked 10 of 49 adversarial answers; see `tools/nlp-bench/RESULTS.md` | 59b95049 | Live/paid comparison still needs owner approval |

### Phase I follow-ups and open decisions carried over

| ID | Item | Source | Pri | Model | Depends | Status | Notes |
|---|---|---|---|---|---|---|---|
| F1 | Run `bin/rails finance:nlp:preview[user_id]` on Development data, then decide OD-2 | Follow-up 1; OD-2 | P2 | Haiku | Dev runtime, owner | Blocked | No Development runtime on this Mac |
| F2 | Independent review of `semantics.json` | Follow-up 2 | P0 | Opus | - | In progress | = B1 |
| F3 | Counterparty rules / personal phrase storage | Follow-up 3; OD-6 | P3 | Opus | OD-6 | Deferred | = D8 |
| F4 | Use engine suggestion (0.4-0.7) in review UI and as hint for model tier | Follow-up 4; OD-8 | P2 | Sonnet | E1, FIE V2 | Queued | Touches BAIE-pinned inputs |
| F5 | Real consented data, score calibration, then retire keyword lists (OD-4) | Follow-up 5; OD-4/5 | P2 | Opus | C6 | Blocked | = C6 |
| F6 | Line-item classification of receipts from `ReceiptUnderstanding.lineItems` | Follow-up 6 | P2 | Sonnet | OCR campaign (product integration B) | Queued | New file under `src/nlp/`; OCR files read-only |
| F7 | Amount, date, recurrence as evidence | Follow-up 7 | P2 | Opus | B2 | Queued | Changes classify signature; parity fixture regenerates |

Open owner decisions (from the Phase I report, section J): OD-1 keep ATM/brokerage/wallet top-ups out of totals; OD-2
backfill of stored Uncategorized rows (preview first); OD-3 Production release; OD-4 keep the keyword-list fallback;
OD-5 real-data evaluation; OD-6 payee rules and personal-phrase storage (migration); OD-7 informational; OD-8 model tier
using engine evidence / paid comparison; OD-9 push to GitHub.

## Owner requests log

| Date | Request | Mapped to |
|---|---|---|
| 2026-12-08 | Workstreams A-E (E text cut off) | all above |

## Restart checkpoint

1. Read this file, then `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md` (latest entries) and `ops/main-commit.sh claims`.
2. Check `git log --oneline -15` and `ops/dev-update.sh status` (Development is not running on this Mac).
3. Pick Ready tasks whose file ownership is unclaimed; claim with label `<lead>-<suffix>`; update the Status/Commits columns in the same commit as the work.
4. Never read `heldout.jsonl`; never push; never write a real-data result that was not measured.

### Where to resume (updated 2026-12-08, end of the first session)

- State: 33 commits since f2ddf009, `main` 112 ahead of `origin/main`, nothing pushed, nothing deployed, no Development
  runtime on this Mac. Chinese report: `docs/progress/NLP_V2_PHASE2_REPORT_zh.md`; its final-gate line is a placeholder
  until the Haiku gate result.
- Finished: A1, A6, B1, B2, C1-C3, D1-D6 (lexicon 2026.12.9, wickes removed), E1, E2, E4. No agent is running.
- Next, in order: E0 (full owner text for workstream E); E3 injection corpus (Sonnet); D7 independent dev, validation and a new
  held-out for the new regions (independent Sonnet; nobody who edits the lexicon reads it); A2 to A5 formal reruns;
  B3 and B4 (audit follow-ups); B5 fixes only after OD-S1..S8.
- Blocked on the owner: OD-S1..S8, OD-L4-1..5, real consented data (C4, C6, F5), native-speaker review of JP and KR,
  push (A7), Development credentials (F1), E0 text.
- L4 stays off (`BILLIE_NLP_L4` unset) until a real-data evaluation shows enough unknown-merchant volume.
