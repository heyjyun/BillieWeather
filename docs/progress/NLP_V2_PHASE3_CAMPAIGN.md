# NLP V2 Phase III: campaign registry (workstreams A, C, D, F, G and the J share)

Campaign `claude-852f5f73` (Opus lead), successor of `claude-fccdda19` (Phase II). Coordination label
`claude-852f5f73-coord` (Sonnet). Companion registry: `docs/progress/OCR_PRODUCT_INTEGRATION_CAMPAIGN.md` (workstreams B, E, H,
I, the J share, 15). Owner brief: `docs/progress/NLP_OCR_PHASE3_OWNER_BRIEF.md`. This file holds the **single owner-decision
registry** for both registries. Restart-safe: a new session reads this file, then the restart checkpoint at the bottom.
Facts below were read on 2026-12-08 (HEAD `0989b3fb`); anything not read is marked UNVERIFIED.

Prior registries (history, do not edit): `NLP_V2_PHASE2_CAMPAIGN.md`, `OCR_CONTINUOUS_ENGINEERING_CAMPAIGN.md`, `NLP_V2_CAMPAIGN.md` (Phase I).
Binding rules for every agent: `/private/tmp/claude-502/s/333721473349/scratchpad/RULES.md` (summary: main only, claims, own paths only,
no push/deploy/Production, heldout sealed, synthetic/public/mocked/real labelled apart).

States: Queued, Ready, In Progress, Implemented, Verified, Integrated, Blocked, Deferred, Deployed.
Integrated means: real caller, contracts, user-facing behaviour where appropriate, safety enforced, tests pass, fallback verified,
privacy satisfied, deployment status documented.

## Task table

Columns: ID | Workstream | Description | Model | Agent | Depends | Claims | Impl status | Verify status | Commits | Risks | Owner auth.
"Old" gives the Phase II / OCR-continuous ID being carried over.

### A. Financial Accounting Semantics V3

| ID | WS | Description | Model | Agent | Depends | Claims | Impl | Verify | Commits | Risks | Owner auth |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A-design | A, C | Semantics V3 ADR (separate direction, kind, user category, accounting, cash-flow, reporting treatment, asset/liability effects; stable category ids; Ruby/TS/SQLite/PG parity; impact previews, rollback) plus personal-classification precedence ADR. Proposed targets for OD-S1..S8 (old B3, B5) | Opus | claude-852f5f73-sem | none | `docs/architecture/nlp-v2/` new ADR files (as claimed by the agent) | In Progress | - | - | Changes historical totals; shared contracts with Task 01 and FIE V2 | OD-S1..S8 for activation; design needs none |
| A-impl1 | A | Implement ADR increments behind a disabled flag (engine fields, no activation); parity fixture regenerated both sides (old B5, B4) | Sonnet | - | A-design | `packages/finance-core/schema/nlp/semantics.json`, `src/nlp/classify.ts`, `app/services/finance/nlp/classify.rb`, `fixtures/nlp/engine-cases.json` | Queued | - | - | Parity drift; Task 01 owns financial mutation paths | Activation needs OD-S1..S8 |
| A-impl2 | A | Sign-convention matrix tests (asset/liability, dir, refund of purchase vs fee, reversed OCR signs) (old B4) | Sonnet | - | A-design | `packages/finance-core/test/nlp/`, `test/services/finance/nlp/` | Queued | - | - | - | none |
| A-impact | A | Impact preview tooling: dry-run showing which historical totals move per rule change; migration and rollback strategy (no silent history rewrite) | Sonnet | - | A-design | new files under `app/services/finance/nlp/` (preview only) | Queued | - | - | Touches `Finance::Domain.infer_kind`: Task 01 coordination first | none for preview; OD-S* for apply |
| A-kind | A | Structural fix of `payment received` kind inference in `financial-schema.json` (old B1 finding S-15, OD-S5) | Opus review, Sonnet impl | - | A-design, OD-S5 | `packages/finance-core/schema/financial-schema.json`, Ruby/TS domain | Blocked | - | - | Shared contract (Task 01, FIE V2) | OD-S5 |
| A-sep | A | Category separate from accounting treatment: explicit field or mapping instead of category-implies-treatment (old B3) | Opus | claude-852f5f73-sem (design part) | A-design | ADR only | Queued | - | - | - | none for design |
| A-rulecount | A | Reconcile 34 vs 25 accounting rule count (old A8) | Haiku | - | none | none | Ready | - | - | - | none |

### C. Personal classification intelligence

| ID | WS | Description | Model | Agent | Depends | Claims | Impl | Verify | Commits | Risks | Owner auth |
|---|---|---|---|---|---|---|---|---|---|---|---|
| C-design | C | Precedence ADR: user-confirmed > explicit personal rules > learned preferences > deterministic semantics > global lexicon > regional terminology > optional AI; invariants never bypassed; per-user isolation; unconfirmed AI never training truth; explanations, undo/reset | Opus | claude-852f5f73-sem (together with A-design) | none | ADR file | In Progress | - | - | Storage for personal rules needs a migration (old D8, OD-6) | OD-6 for migration |
| C-impl1 | C | Precedence resolver and explanation payload in both engines, using existing `MerchantRule` storage (no migration) | Sonnet | - | C-design | `app/services/finance/categorizer.rb`, `merchant_rule.rb`, `packages/finance-core/src/categorizer.ts`, `src/nlp/` | Queued | - | - | `categorizer.rb` is the hottest shared file (Task 01 mutation paths, FIE V2 reads) | none |
| C-impl2 | C | Learning from confirmed corrections, merchant/account preferences, recurring patterns, undo/reset, edit/delete (needs storage decision) | Sonnet | - | C-impl1, OD-6 | `db/schema.rb` + migration, SQLite migrations dir | Deferred | - | - | Migration order with Task 01 (claim `db/schema.rb`) | OD-6; no Production migration without instruction |
| C-isol | C | Per-user isolation tests and "personal learning never corrupts global engine" tests | Sonnet | - | C-impl1 | `test/services/finance/nlp/` | Queued | - | - | - | none |

### D. L4 and BAIE integration

| ID | WS | Description | Model | Agent | Depends | Claims | Impl | Verify | Commits | Risks | Owner auth |
|---|---|---|---|---|---|---|---|---|---|---|---|
| D-design | D | Re-read ADR-008; plan wiring into Categories review, Uncategorized review, preview/apply, client API via `Ai::Gateway` (consent, routing, metering, budgets, breakers, kill switches, audit history, undo); L4 never overrides locked rows, confirmed rules, accounting movements | Opus | - | A-design (precedence) | ADR addendum | Queued | - | - | BAIE-pinned inputs (OD-L4-2..4) | OD-L4-1..5 for live use |
| D-wire | D | Wire `L4Adapter` into the preview/apply controllers behind `BILLIE_NLP_L4` (off by default), mocked provider only; undo and audit rows (old E2 follow-on, OD-L4-5) | Sonnet | - | D-design | `app/controllers/finance/` categorize controllers, views, `app/services/finance/nlp/` | Queued | - | - | `ai_categorizer.rb` and `ai/gateway.rb` are read by FIE V2 branches: announce first | OD-L4-5 for UI wiring in Production; Development behind flag is within delegation |
| D-inject | D | Injection corpus through `L4Adapter.preview` with mocked gateway incl. adversarial answers (old E3) | Sonnet | - | none | `test/services/finance/nlp/l4_adapter_*` | Ready | - | - | - | none |
| D-eval | D | Mocked-model evaluation extension; real incremental value only evaluated with real data; simulated results labelled mocked (old E4 follow-on) | Sonnet | - | D-inject | `tools/nlp-bench/` l4 files | Queued | - | - | Simulated is not real model performance | live comparison needs OD-L4-1 |
| D-E0 | D | Full owner text for workstream E was cut off in Phase II (old E0); the Phase III brief section 8 now supplies the requirements; mark closed once D-design cites it | Opus | lead | none | none | Ready | - | - | - | none |

### F. International NLP expansion and validation

| ID | WS | Description | Model | Agent | Depends | Claims | Impl | Verify | Commits | Risks | Owner auth |
|---|---|---|---|---|---|---|---|---|---|---|---|
| F1 | F | Lexicon collision detection against ordinary language (WICKES/WICKER class: names of six letters or more fuzzy-matching common words); systematic sweep of existing names; validator rule in both loaders | Sonnet | claude-852f5f73-lex | none | `packages/finance-core/schema/nlp/**`, `tools/nlp-bench/` validator, `app/services/finance/nlp/lexicon*` (as claimed by the agent) | In Progress | - | - | Lexicon edits regenerate parity fixture; heldout stays sealed | none |
| F2 | F | Independent regional dev/validation sets (US, CN, HK/MO, TW, JP, KR, UK, EU, processors, bank descriptors) with provenance public or synthetic; new frozen held-out written by an author who never reads the lexicon (old D7) | Sonnet (independent) | - | F1 | `tools/nlp-bench/corpus/` new files | Queued | - | - | Leakage; no fabricated native review | none |
| F3 | F | Quality expansion: aliases, abbreviations, OCR misspellings, transliteration, mixed language, ambiguous brands, institution terms, bank-specific descriptions (old D3, D5 gaps: HK/TW and JP/KR bank descriptors, SEPA wording) | Sonnet | - | F1, F2 | `merchants.*.json`, `institutions.json`, `terms.json` | Queued | - | - | Invented descriptors forbidden: need public wording | none; native-speaker check stays open |
| F4 | F | Routine lexicon maintenance and re-validation after each lexicon change | Haiku | - | F1 | none | Queued | - | - | - | none |

### G. Real-data evaluation and calibration (`tools/nlp-real-eval/`)

| ID | WS | Description | Model | Agent | Depends | Claims | Impl | Verify | Commits | Risks | Owner auth |
|---|---|---|---|---|---|---|---|---|---|---|---|
| G1 | G | Extend the framework: calibration bands, error analysis, high-confidence errors, regional breakdowns, transaction-kind accuracy, reporting impact, merchant resolution, OCR field accuracy, statement reconciliation accuracy, matching accuracy, performance/resources; validated on labelled synthetic/public fixtures only (old C4 plan part) | Sonnet | - | none | `tools/nlp-real-eval/` | Ready | - | - | Result classes must stay apart: synthetic, public, mocked, real | none for synthetic |
| G2 | G | Real-data run and report (old C6, F5, F1) | Opus | - | G1, OD-5 | docs only | Blocked | - | - | No result may be written without data | OD-5 (owner data) |

### J. Regression share (NLP side; OCR side in the companion registry)

| ID | WS | Description | Model | Agent | Depends | Claims | Impl | Verify | Commits | Risks | Owner auth |
|---|---|---|---|---|---|---|---|---|---|---|---|
| J-regress | J | Investigate the previous gate's 2 vitest and 2 Rails failures (clean export of 2640ab1c: vitest 4345 passed / 2 failed / 16 skipped; Rails 3805 tests, 2 failures; tsc clean; lexicon 2026.12.9 consistent). Classify each: confirmed defect / confirmed env / suspected env / unresolved; check git-dependent tests in archive exports, web build output, PDF.js worker init, shared Vite cache, test isolation, fixture contamination. Never change expectations to hide a failure | Sonnet | claude-852f5f73-regress | none | none (read-only unless a defect fix is claimed) | In Progress | - | - | - | none |
| J-deps | J | Dependency security checks (bundler-audit, cargo-audit, npm audit, lock-file review); I3 left 7 cargo warnings with no patch | Haiku | claude-852f5f73-deps | none | none | In Progress | - | - | Updates are only proposed if they need a lockfile change | none |
| J-gate | J | Full gate on an identified commit: tsc, client, finance-core, Rails, Ruby/TS parity, lexicon validation, OCR browser tests, financial invariants, tenant isolation, dependency security, Development build, benchmarks | Sonnet | - | J-regress, all impl | none | Queued | - | - | - | none |
| J-baseline | J | Old A2, A3, A5 formal reruns (full suites, parity replay, `nlp:false` rollback) folded into J-gate | Haiku | - | J-regress | none | Queued | - | - | - | none |

### Carried over from Phase II / OCR-continuous (mapping)

| Old ID | Status then | Now |
|---|---|---|
| NLP A1, A6, B1, B2, C1-C3, D1-D6, E1, E2, E4 | Completed | Closed, history only |
| NLP A2, A3, A5 | Queued | J-baseline |
| NLP A4 (regression triage of other campaigns' touches) | Queued | Done in part by section "Cross-campaign check" below; remainder in J-regress |
| NLP A7, OCR A3 (push) | Blocked | Moved to workstream 15, `OCR_PRODUCT_INTEGRATION_CAMPAIGN.md` row G15-1 |
| NLP A8 | Ready | A-rulecount |
| NLP B3, B4, B5 | Ready / In progress | A-sep, A-impl2, A-impl1 |
| NLP C4, C6 | Queued / Blocked | G1, G2 |
| NLP D7 | Queued | F2 |
| NLP D8, F3 | Deferred | C-impl2 (OD-6) |
| NLP E0, E3 | Ready | D-E0, D-inject |
| NLP F1 (Dev preview of OD-2 backfill), F4, F6, F7 | Blocked / Queued | F1-dev: see OCR registry I-env (needs Development runtime); F4 folds into D-design; F6 is OCR B4/B6 line items (OCR registry B4-lines); F7 (amount/date/recurrence as evidence) becomes A-design input |
| OCR-cont. A1, B1 (gaps 1 and 6 done) | In progress | OCR registry B1-B4 |
| OCR-cont. A4, J2 | Deferred | owner D-18, D-17 (decision registry) |

## Owner-decision registry (single registry for both campaigns)

Rule: an open decision never stops unrelated work. "Continues" says what proceeds meanwhile. Recommendation "pending Opus review" means
the accounting design (A-design) will state it; do not treat the "default today" as a recommendation. Sources: Phase I OD-1..9 (`NLP_V2_CAMPAIGN.md`
section J), SEMANTICS-AUDIT OD-S1..8, ADR-008 OD-L4-1..5, OCR final report section 31 D-1..D-22 (Chinese; details there).

### Accounting semantics (OD-S, source `docs/architecture/nlp-v2/SEMANTICS-AUDIT.md`)

| ID | What | Why approval needed | Alternatives | Recommendation | Consequences | Work continues |
|---|---|---|---|---|---|---|
| OD-S1 | Loan, mortgage, vehicle payments: full amount as expense today vs split principal (liability reduction) and interest/fees | Changes historical totals, net worth, forecast, tax review | Full expense (today, common convention); principal as transfer to loan account; split with estimated state | pending Opus review (A-design) | Activation moves spending totals; needs impact preview and rollback | Yes: engine fields behind a disabled flag |
| OD-S2 | Tax refund: income root today vs reduction of tax expense / distinct class | Tax reports and period totals | Income; net against tax expense when linked; distinct class | pending Opus review | Totals and tax department | Yes |
| OD-S3 | Reimbursements: income today vs net the linked expense | Double-count risk | Income; reduce linked expense; distinct class | pending Opus review | Totals, budgets | Yes |
| OD-S4 | ATM cash: withdrawal and cash deposit as transfers today | Right only if cash tracked | Withdrawal as expense when no cash account; deposit as income or unresolved | pending Opus review | Spending totals | Yes |
| OD-S5 | `payment received` into checking: card payment (hides income) | Needs `financial-schema.json` kind_inference change (shared contract) | Card payment; income; unresolved by account type/counterparty | pending Opus review | Shared contract with Task 01 | Yes, A-kind blocked |
| OD-S6 | Wallet cash-out, instant transfer, incoming wire, 汇款 in, source untracked | Hides gig income or winnings if wrong | Transfer; income; unresolved | pending Opus review | Totals | Yes |
| OD-S7 | P2P money in: income today vs Needs Review | Roommate paybacks counted as income | Income; Uncategorized review | pending Opus review | Totals, review queue size | Yes |
| OD-S8 | Loan proceeds: structural Income today | Needs liability-increase representation | Income; financing inflow plus liability; unresolved | pending Opus review | Liability balances need linkage and user confirmation | Yes |

### L4 (OD-L4, source ADR-008)

| ID | What | Why approval needed | Alternatives | Recommendation | Consequences | Work continues |
|---|---|---|---|---|---|---|
| OD-L4-1 | Enable `BILLIE_NLP_L4` in Development, later Production; accept paid live calls | New paid calls | Stay off; mocked only | Keep off until real unknown-merchant volume is shown (G2) | Cost; disclosure | Yes: mocked integration (D-wire) |
| OD-L4-2 | Send `normalized.folded` instead of `AiCategorizer.clean_text` | Changes BAIE/FIE V2-documented inputs | Keep clean_text | Keep until FIE V2 announced | Cache keys, disclosure | Yes |
| OD-L4-3 | Richer context (account type, engine candidates as hints) | New disclosure and consent text | Keep minimal | Keep minimal | Consent change | Yes |
| OD-L4-4 | Structured S2 `categorize` route in `capabilities.v1.json` | BAIE/FIE V2-owned file | Current route | Defer to FIE V2 | Per-item candidate restriction | Yes |
| OD-L4-5 | Wire L4 into Categories preview panel and client API | User-facing AI disclosure | Development flag only | Development flag, off elsewhere | Production exposure | Yes (flagged) |

### Phase I decisions (OD-1..9)

| ID | What | Why approval needed | Alternatives | Recommendation | Consequences | Work continues |
|---|---|---|---|---|---|---|
| OD-1 | Keep ATM/brokerage/wallet top-ups out of totals | Totals semantics (overlaps OD-S4/S6) | Count as spending | pending Opus review (folded into OD-S4/S6) | Totals | Yes |
| OD-2 | Backfill of stored Uncategorized rows (preview first) | Rewrites stored categories | Preview only; never | Preview in Development when runtime exists | History | Yes, preview needs Dev runtime |
| OD-3 | Production release of the NLP engine | Production operation | Stay Development | Owner instruction only | Production behaviour | Yes |
| OD-4 | Keep keyword-list fallback (`nlp: false`) | Removal is irreversible in practice | Retire after calibration | Keep | Two code paths | Yes |
| OD-5 | Real-data evaluation on owner-consented local data | Private financial data | Synthetic only | Provide (the missing evidence) | Calibration, L4 value | Yes: synthetic framework |
| OD-6 | Payee rules and personal-phrase storage (migration) | Migration, schema ownership | In-memory; reuse `MerchantRule` | Reuse `MerchantRule` first (C-impl1), migration later | Migration cannot be edited once shipped | Yes |
| OD-7 | Informational (Phase I) | none | - | - | - | Yes |
| OD-8 | Use engine suggestion for model tier / paid comparison | New paid calls and BAIE inputs | No | Defer | Cost | Yes |
| OD-9 | Push to GitHub | Push policy | Stay local | See workstream 15: local main equals origin/main at 0989b3fb, so nothing is pending today | - | Yes |

### OCR decisions (D-1..D-22, source `OCR_H3_H10_FINAL_REPORT_zh.md` section 31)

| ID | What | Why approval needed | Alternatives | Recommendation | Consequences | Work continues |
|---|---|---|---|---|---|---|
| D-1 | Push `main` | Push policy, Render check | Stay local | Superseded in fact: `origin/main` equals local main (see workstream 15); future pushes need owner instruction | - | Yes |
| D-2 | Real redacted documents for offline OCR evaluation | Private data | Synthetic only | Provide | No real-world conclusions without it; blocks Production confidence | Yes |
| D-3 | Auto-ledger posting | Financial safety | Re-evaluate after D-2, D-19 | Keep off | Silent wrong amounts | Yes |
| D-4 | Production `ocr_text` plaintext: plan steps 2-9 in order | Irreversible on existing rows | Encrypt; leave | Approve steps in order; reversible steps 1-3, 6, 8 implemented now (E registry) | Existing-row handling irreversible | Yes: reversible pieces |
| D-5 | H7 learning store persistence (SQLite migration) | Migration immutable once shipped | Memory only | Approve after migrations-dir coordination | Checksums verified by installed apps | Design yes; migration Deferred |
| D-6 | Local Rails test DB | Environment | - | Done (test DB works) | - | Yes |
| D-7 | Mac statement engine: Apple Vision vs PP-OCR | Needs real-document comparison | Keep Vision | Compare after D-2 | PP-OCR about 3x slower | Yes |
| D-8 | Native ONNX prototype (subprocess, CPU, 2-4 threads) | New native dependency | WASM only | Approve prototype only, isolated | +50% peak memory; packaging | Yes: memo and isolated design |
| D-9 | FX data model (foreign-currency ledger, printed rates) | Irreversible data model | Settlement currency only | Product decision; engine never invents rates | Schema | Yes |
| D-10 | Safety panel visible beyond dev builds | Users read suggestions as conclusions | Internal testers | Keep dev-only, read-only | - | Yes |
| D-11 | More validated scripts (Cyrillic, Greek, Thai...) | One wrong word flips direction | Add now | Not before native review and real samples | - | Yes |
| D-12 | Default policy | - | `checksum` | Keep `strict` (no approval needed) | - | Yes |
| D-13 | Accept date-order-preserving misread risk | Residual risk | `strict-dates-3d` (coverage about half) | Accept and show date range | - | Yes |
| D-14 | `acceptRepairs` | - | On (+0.6 pts) | Keep off (no approval needed) | - | Yes |
| D-15 | Optional external AI for OCR | Sends financial documents out | - | Not implemented | - | Yes |
| D-16 | Hooks path (main-only hooks) | Superseded: hooks are enabled for the main worktree (commit 0989b3fb) | - | Closed | - | Yes |
| D-17 | Pin Node 24.15.0 as toolchain | Repo-wide toolchain | Fix tests for Node 26 | Pin | Unpinned full runs are not a gate | Yes (mise exec in use) |
| D-18 | Remove worktree `BillieWeather-ocr-h1` and branches ocr-stage-h1/h2, ocr-h3-h10 | Deletion of others' refs | Keep | `ocr-h3-h10` is 0 commits ahead of main (verified); owner may delete after confirming no uncommitted work | Disk, clutter | Yes |
| D-19 | blind-3 set | Needs independent author | Skip | Generate after algorithm freeze | Without it, post-blind-2 gains are not unseen-document claims | Yes |
| D-20 | Matching suggestions UI and confirm-attach action | Wrong attach pollutes records | Defer | Read-only list first | - | Yes |
| D-21 | Selective second engine in product | Latency and energy | Off | Decide after D-7 | - | Yes |
| D-22 | Development runtime on this Mac | Resolved in part: `.env.local` and identity `.env` exist since 15:45 today; see Development status | - | Another session is running `ops/dev-update.sh run --force`; do not interfere | GUI verification pending | Yes |

## Cross-campaign check (2026-12-08 about 16:00, read-only)

Facts (VERIFIED by command):
- `git fetch` done. Local `main` = `origin/main` = `0989b3fb`; ahead 0, behind 0.
- Worktrees: `BillieWeather-fie-v2` (fie-v2, 18 ahead of main, 114 behind), `-fie-v2-baie` (69 / 114), `-fie-v2-eval` (108 / 114),
  `-fie-v2-forecast` (42 / 114), `-ocr-h1` (ocr-h3-h10, 0 ahead / 39 behind, fully merged). Branches ocr-stage-h1 and ocr-stage-h2 are local and stale.
- Branch changes versus their merge base touching our paths: none touch `categorizer.rb`, `ai_categorizer.rb`, `ai/gateway.rb`,
  `router.rb`, `tasks.rb`, `capabilities`, `finance/nlp/**`, `packages/finance-core/**`, receipt/statement importer files, `db/schema.rb` or SQLite migrations.
  They touch `app/services/ai/*` (agent, evidence, financial_reads, semantics/*, route_policy...): fie-v2 and fie-v2-forecast only `ai/evidence.rb`;
  fie-v2-baie and fie-v2-eval about 120 files under `app/services/ai/`. fie-v2-baie/eval read `Finance::AiCategorizer` (call site 13, per Phase II announcement).
- Live claims (`ops/main-commit.sh claims`): only `claude-eeacfe1b-coord` (Task 01: `docs/campaigns/task-01/*`, `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md`). The shared coordination file is therefore claimed; our entry went to `docs/handoff/nlp-v2/COORDINATION.md`.
- Task 01 (`claude-eeacfe1b`, registered 15:52): plans an additive Rails migration and a trigger installer, so it will claim `db/schema.rb`. Our migrations (C-impl2, OCR B5, E backfill) must queue behind it. Its handoff is `docs/handoff/task-01/` (TASK-01-HANDOFF.md, FINANCIAL-MUTATION-INVENTORY.md, CROSS-CAMPAIGN-DEPENDENCIES.md). `db/schema.rb` last changed at `d4266308`; latest SQLite migration `0037_budget_view.sql`.
- Uncommitted in the main checkout at start: only `docs/progress/NLP_OCR_PHASE3_OWNER_BRIEF.md` (this campaign's).
- Other tasks.tsv entries: FIE V2 `claude-b7d5a10d`, NLP Phase I `claude-f4e13327`, Phase II `claude-fccdda19`, Task 01 `claude-eeacfe1b`, this campaign `claude-852f5f73`.

### Overlap matrix (our task x other campaign; X = shared file, - = none found)

| Our task | Task 01 | FIE V2 / BAIE / Eval / Forecast | Performance | Notes |
|---|---|---|---|---|
| A-impl1, A-kind (classify, semantics.json, financial-schema.json, `Finance::Domain`) | X (mutation paths, kind inference) | - | - | announce first |
| C-impl1 (`categorizer.rb`, `categorizer.ts`, `merchant_rule.rb`) | X (mutation paths) | read only (BAIE reads categories) | - | smallest possible edits, claim just before editing |
| C-impl2, B5, E backfill (migrations) | X (`db/schema.rb`) | - | - | serialize: Task 01 first |
| D-wire (`ai_categorizer.rb`, `ai/gateway.rb`, controllers) | - | X (call site 13/13b, `capabilities`) | - | do not edit gateway/router/tasks; add only new files |
| F1-F4 (lexicon) | - | - | - | free |
| OCR B1 (`universalImport`, statement import) | X (statements_controller claimed earlier by `-pag`, statement data inventory) | - | X (statements pagination) | client files only; read-only on Rails statements |
| OCR B4/B6 (receipt, matching, `receipt_reconciler.rb`) | X (reconciliation) | - | - | reuse, minimal edits |
| E (`ocr_text`, admin transfer catalog) | X (transfer/export paths: UNVERIFIED) | - | - | reversible pieces only |

### Safe implementation order

1. Free now: F1-F4, G1, J-*, D-inject, E log/minimization code, OCR B2/B3 client-side services, H, I.
2. After A-design and C-design ADRs land: A-impl1/A-impl2 (engine, flag off), C-impl1.
3. D-wire after C-design precedence; announce to FIE V2 before touching `ai_categorizer.rb` call sites.
4. Migrations last, after Task 01 claims and lands `db/schema.rb`; SQLite migrations only after coordinating the dir.
5. Merging of fie-v2 branches is not ours; if they merge, re-run the Ruby/TS parity and `test/services/finance` first.

First-wave blockers for named agents: none found. Watch: `claude-852f5f73-ocrb1` and `-priv` should not edit the claimed `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md`; `-priv` must not add a migration (Task 01 will hold `db/schema.rb`).

## Owner requests log

| Date | Request | Mapped to |
|---|---|---|
| 2026-12-08 | Phase III prompt (brief `NLP_OCR_PHASE3_OWNER_BRIEF.md`): workstreams A-J and 15 | all rows in both registries |

## Restart checkpoint (2026-12-08, coordination agent)

1. Read this file, the companion registry, `docs/handoff/nlp-v2/COORDINATION.md` (latest entry), `ops/main-commit.sh claims`, `git log --oneline -15`.
2. Run `ops/dev-update.sh status`; another session was running `run --force` at 15:49. Do not stop or restart :3000/:8100 by hand.
3. First wave running (labels): `claude-852f5f73-sem` (A-design, C-design), `-regress` (J-regress), `-ocrb1` (OCR B1), `-priv` (OCR E), `-lex` (F1), `-deps` (J-deps).
4. When an agent reports, update its row (Impl, Verify, Commits) in the same commit as its work; release claims.
5. Never: push, deploy, read `heldout.jsonl` if changing engine or lexicon, write a real-data result that was not measured.

## Status at end of session 1 (2026-12-08 23:20, lead `claude-852f5f73`)

Individual rows above were updated by some agents but not all; this section is authoritative for session 1.
Consolidated Chinese report: `docs/progress/NLP_OCR_PHASE3_REPORT_zh.md` (sections 16-19: debt, owner decisions, restart).
Actual execution state: `python3 -I ops/campaign-status.py` (no agents or processes running, no claims held).

- Implemented + verified (tests in clean exports): A SEM-0..8 (446c7154, 95391cf7, review fixes 2ce0a7d6); C PCI-1..5 (d4af1d6c,
  583d0908, cb7bb803); D L4 caller + production guard + single batch (c30c0f2a, 84f296ba, 6ccc813e, 1d83c51a); F collision
  checker and lexicon 2026.12.10/11 (c5c40dd1, 0b5a5c40), regional sets (a9450ab8, c4853d26); G eval (ce05ab96, 37599680);
  OCR B1 (6eceb4be), B4 (8bf6c6be, 4f5fc660), B6 (550aba55), E (8ce1014b), H memo (b4475117); J (45ede4ab, feb5d36c,
  a3607878, 500ae6a3, 88c984c5); avo (14c2d1c5); high-risk review (0426acd7).
- Gate: release regression of candidate 9127f5ea (all of the above up to feb5d36c, minus Task 01) PASSED.
- Development: 12fb8ea1 deployed (build 1700). Production: candidate owned by the Performance session; not claimed live here.
- Deferred behind Task 01's migration: PCI-6..10, receipt link table, B5 learning store, E backfill.
- Blocked on the owner: see section 17 of the Chinese report.
