# Owner brief: Financial NLP V2 Phase III and OCR Product Integration (2026-12-08)

Condensed by `claude-852f5f73` from the owner's prompt of 2026-12-08. Every requirement is kept; only wording is shortened.
Registries: `docs/progress/NLP_V2_PHASE3_CAMPAIGN.md`, `docs/progress/OCR_PRODUCT_INTEGRATION_CAMPAIGN.md`.

## 1-2. Mission and models

Take over NLP V2 and OCR continuous engineering from `claude-fccdda19` and turn the engines into an integrated, reliable,
secure, usable product. Do not rebuild finished engines. Model cap: Opus medium (about 20%: accounting semantics,
data integrity, transaction kind, personal classification architecture, OCR/NLP integration architecture, security
decisions, hard cross-campaign conflicts, high-risk reviews). Sonnet about 65% (implementation, integration, coordination,
evaluation, regressions, Development verification). Haiku about 15% (routine tests, env inspection, fixtures, docs,
dependency checks, lexicon maintenance, git inspection, cleanup). No Fable. Cheapest capable model per task.

## 3-4. Recovery and coordination

Recover from the Phase II/OCR registries, reports, SEMANTICS-AUDIT, ADR-007, ADR-008, OCR_TEXT_PROTECTION_PLAN,
CROSS_CAMPAIGN_COORDINATION, tools/nlp-bench/REAL-DATA.md and the policies. A Sonnet coordination agent coordinates this
campaign's agents and other campaigns (Financial Data Consistency / Task 01, FIE V2, BAIE, Performance, multi-account,
database/infra, release agents): claims, worktrees, branches, handoffs, overlapping files, migrations, schemas, API
contracts, safe order, persistent records, prompt release of claims; escalates hard conflicts to Opus. It is a campaign
coordinator, not the Final Integration Coordinator. Never overwrite others' uncommitted work; never assume another
campaign stopped. Worktrees only where policy and explicit authorization permit (CLAUDE.md: not without explicit owner
authorization for the task), otherwise claims plus isolated test environments.

## 5. Workstream A: Financial Accounting Semantics V3 (Opus design, Sonnet implementation)

Proposed targets for OD-S1..S8, to validate against product behaviour, correctness and compatibility. Where owner
authorization is needed, implement behind a disabled flag or defer activation.
- S1 loans/mortgages: split principal (reduces liability, not expense), interest and fees (expense), total cash outflow;
  no fabricated split, keep original amount with an unresolved/estimated state.
- S2 tax refunds: reduce matching tax expense when identifiable, else distinct tax-refund class; period/tax-report safe.
- S3 reimbursements: reduce linked expense when reliably linked, else distinct class; no double counting as income.
- S4 ATM/cash deposits: verified owned bank<->cash moves are transfers; ATM not auto-expense, deposit not auto-income;
  unresolved when ownership/source unknown.
- S5 payment received: use account type, direction, counterparty, institution conventions, matches, user rules; money into
  checking is not automatically a card payment; incoming payment not automatically income.
- S6 wallet cash-out / incoming transfers: owned-account moves are transfers; distinguish verified income from unresolved
  incoming funds.
- S7 P2P (Zelle, Venmo, Cash App, WeChat, Alipay...): never income/expense by direction alone; Needs Review without evidence.
- S8 loan proceeds: financing inflow plus liability increase, not income; no liability balance changes without reliable
  linkage and user confirmation.
Architecture: separate direction, kind, user category, accounting, cash-flow and reporting treatment, asset/liability
effects; stable category identifiers over display names; TS/Ruby/SQLite/PostgreSQL parity; keep user-confirmed
classifications; never silently rewrite history; impact previews, migration strategy, rollback, tests for anything that
changes historical totals; coordinate with Task 01 and FIE V2 before changing shared financial contracts.

## 6. Workstream B: OCR product integration

B1 H1+H3 into the existing statement import (structure, tables/columns, extraction, dates, debit/credit, balance
reconciliation, multi-page, institution formats, multi-currency, ambiguous layouts); reuse adapters and safety; no
parallel pipeline unless necessary; keep Statements Import working; map to the canonical transaction format with
provenance. B2 H4 in statement and receipt flows (currency codes/symbols/ambiguity, decimals, zero-decimal currencies,
localized dates, debit/credit, FX info, terminology); never invent rates or currencies. B3 H5 fusion in the orchestrator:
conditional primary/secondary engine selection, quality assessment, evidence comparison, conflicts, resource-aware
fallback, timeouts/cancellation; measure accuracy, latency, memory, energy; no needless latency. B4 H6 receipts/invoices:
merchant, date, currency, subtotal, tax, discounts, tips, total, line items, invoice ids; evidence-backed suggestions only;
manual editing kept; never overwrite confirmed values; never auto-post unverified OCR to the ledger. B5 H7 persistent,
privacy-preserving, local-first learning: user corrections, merchant, repeated layouts, institution formats, confirmed
field mappings, history, reset/delete, versioning, tenant isolation; no raw documents or OCR text to external providers
without consent; prepare migrations and tests; no Production migrations without authorization. B6 H8 matching in receipt
and transaction flows: amount, currency, date, merchant, account, direction, duplicates, confirmed links; ranked
candidates with reasons; confirm/reject/undo/reconsider; no cross-account/tenant leakage; no automatic merge of ambiguous
records; reuse ReceiptMatcher and reconciliation services.

## 7. Workstream C: Personal classification intelligence (Opus architecture, Sonnet implementation)

User rules, learning from confirmed corrections, merchant/account preferences, recurring patterns, description and
counterparty patterns, personal vs business, category hierarchy changes, conflict resolution, rule priority, explanations,
undo/reset, edit/delete. Explicit precedence: user-confirmed transaction > explicit personal rules > learned preferences >
deterministic financial semantics > global lexicon > regional terminology > optional AI suggestions; accounting invariants
are never bypassed by preferences. Strict per-user isolation. Unconfirmed AI predictions are never training truth. Personal
learning never corrupts the global engine.

## 8. Workstream D: L4 and BAIE integration

Recover ADR-008. Wire L4 into Development flows (Categories review, Uncategorized review, existing preview/apply, client
API where appropriate) through Ai::Gateway, consent, routing, metering, budgets, circuit breakers, kill switches,
classification audit history, undo. No separate AI infrastructure. Deterministic first; L4 never overrides locked rows,
confirmed personal rules, accounting movements, high-confidence deterministic results or safety invariants. Off by
default; full integration verified with mocked providers; Development experiments behind flags; no new paid calls or
wider disclosure without authorization; never auto-on in Production; evaluate real incremental value before recommending;
simulated results are not real model performance.

## 9. Workstream E: OCR privacy and security

`finance_receipts.ocr_text` plaintext: per the H10 plan, data minimization, optional raw retention, encryption of retained
text, secure migration/backfill, retention, user deletion, tenant isolation, backups, admin export restrictions, log
filtering, per-user and per-IP rate limits, local SQLite isolation. Prefer not keeping raw text. Prepare removal of raw OCR
text from the admin transfer catalog. No silent deletion of user data; no credential rotation, unauthorized secret access or
irreversible Production migration. Implement and test reversible pieces. Review Rust dependency warnings and mobile OCR
security; compile/test Swift and Kotlin where supported.

## 10. Workstream F: International NLP expansion and validation

Quality over volume (lexicon about 7,049 names/aliases, 2,676 descriptive terms). Regions: US, mainland China, HK/Macau,
Taiwan, Japan, Korea, UK, Europe, payment processors, bank-specific descriptions. Aliases, abbreviations, OCR misspellings,
transliteration, mixed language, ambiguous brands, fuzzy false positives, institution terms, regional semantics.
Systematically investigate the WICKES/WICKER pattern and build collision detection against ordinary language. Independent
regional evaluation sets with explicit provenance (public or synthetic); no fabricated native-speaker review or real
statements; frozen held-out sets, no leakage.

## 11. Workstream G: Real-data evaluation and calibration (`tools/nlp-real-eval/`)

Calibration, error analysis, reporting impact, merchant resolution, regional breakdowns, transaction-kind accuracy,
high-confidence errors, OCR field accuracy, statement reconciliation accuracy, matching accuracy, performance/resources.
Keep synthetic, public, mocked-model and real results strictly apart. No private records without authorization; build and
validate with labelled synthetic/public fixtures; do not block on owner data.

## 12. Workstream H: OCR performance and native ONNX

Recover H9. Do not replace the production OCR runtime. Investigate native ONNX architecture, supervised workers,
cancellation/timeouts, packaging, signing, memory limits, model integrity, startup, multi-document loads, Apple Vision
interop, WASM fallback. Isolated prototype only if policy permits. Keep Apple Vision and WASM working. Compare end to end.
No large native dependencies in Stable/Production without a release decision.

## 13. Workstream I: Development environment recovery

Re-inspect (.env.local, identity-api .env, updater agent, Dev.app, :3000/:8100). Use authorized credential sources only; no
fake credentials, no Production credentials in Development. If still missing: record prerequisites, prepare non-secret
config and procedures, continue. Where possible: restore updater, build/install Dev.app, start services, verify OCR/NLP
flags, end-to-end smoke tests, GUI checks at key acceptance points.

## 14. Workstream J: Regression and release readiness

Previous gate: client+finance-core 4,345 passed / 2 failed / 16 skipped; Rails 3,805 tests, 2 failures, 0 errors, 3 skips;
coverage 92.3%; tsc clean; lexicon consistent. Do not dismiss the failures as environmental: investigate git-dependent tests
in archive exports, web build output differences, intermittent PDF.js worker init, shared Vite cache, test isolation,
cross-campaign fixture contamination. Gates on an identified commit: tsc, client, finance-core, Rails, Ruby/TS parity,
lexicon validation, OCR browser tests, financial invariants, tenant isolation, dependency security, Development build,
benchmarks. Never change expectations to hide failures. Classify: confirmed defect / confirmed env / suspected env / unresolved.

## 15. Git, sync and deployment

Inspect local/remote revisions, commit ownership, secret scanning, large files, migration order, release policy, Render
fallback status, Cloud Run architecture. No blind push; prepare sync and deploy readiness; authorized Development
operations only; no unauthorized push, Production deploy, Stable release, destructive or irreversible migration.

## 16-19. Execution, limits, registries, completion

Work autonomously; reversible decisions without asking; owner decisions go to a persistent registry with implications,
affected tasks, reversible preparation, and all unaffected work continues. New owner requirements are added to the
registry and assigned. On usage limits: persist state, keep claims and recovery info, do not switch accounts. Registry
columns: ID, workstream, description, model, agent, dependencies, claims, implementation status, verification status,
commits, risks, owner authorization, restart checkpoint. States: Queued, Ready, In Progress, Implemented, Verified,
Integrated, Blocked, Deferred, Deployed. Product-integrated means: real caller, contracts, user-facing behaviour where
appropriate, safety enforced, tests pass, failure/fallback verified, privacy satisfied, deployment status documented.

## 20. Final report (Chinese)

Sections: executive summary; NLP; OCR; accounting architecture; personal classification; integration status; before/after
accuracy and performance; real vs synthetic; security/privacy; tests and unresolved failures; model/agent assignments;
cross-campaign conflicts; git status; Development status; Production/Stable readiness; technical debt; owner decisions
(ID, what, why, alternatives, recommendation, consequences, whether work continues); can the conversation close; restart
checkpoints; next Fable campaign recommendations if justified. No inflated percentages.
