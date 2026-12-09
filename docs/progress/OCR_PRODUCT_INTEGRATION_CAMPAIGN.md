# OCR Product Integration: campaign registry (workstreams B, E, H, I, the J share, 15)

Campaign `claude-852f5f73` (Opus lead), successor of `claude-fccdda19` (OCR continuous engineering). Coordination label
`claude-852f5f73-coord`. Companion registry (NLP A, C, D, F, G, J share, and the **single owner-decision registry**, cross-campaign
overlap matrix and safe order): `docs/progress/NLP_V2_PHASE3_CAMPAIGN.md`. Owner brief: `docs/progress/NLP_OCR_PHASE3_OWNER_BRIEF.md`.
Prior history (do not edit): `OCR_CONTINUOUS_ENGINEERING_CAMPAIGN.md`, `OCR_H3_H10_FINAL_REPORT_zh.md`, `OCR_H3_H10_MASTER_CAMPAIGN.md`.
Facts read 2026-12-08 (HEAD `0989b3fb`); anything not read is UNVERIFIED.

Safety invariants carried over: fail closed; `ledgerWriteAuthorized` and `autoActionAuthorized` stay false (invariant test
`safety/invariants.test.ts`); nothing reaches the ledger without user review; safety policy never weakened for coverage;
no raw documents or OCR text to external providers without consent. Rules for agents: scratchpad `RULES.md`.

States: Queued, Ready, In Progress, Implemented, Verified, Integrated, Blocked, Deferred, Deployed.
Columns: ID | WS | Description | Model | Agent | Depends | Claims | Impl | Verify | Commits | Risks | Owner auth.

## Task table

### B. OCR product integration

| ID | WS | Description | Model | Agent | Depends | Claims | Impl | Verify | Commits | Risks | Owner auth |
|---|---|---|---|---|---|---|---|---|---|---|---|
| B1 | B | Statement intelligence: H1+H3 into the existing statement import (structure, tables/columns, dates, debit/credit, balance reconciliation, multi-page, institution formats, multi-currency, ambiguous layouts); reuse adapters and safety; canonical transaction format with provenance; Statements Import keeps working (old OCR B1 gaps, B2) | Sonnet | claude-852f5f73-ocrb1 | none | as claimed by the agent (`clients/universal/src/services/` import files) | In Progress | - | prior: 684f508f (gap 1 panel gate), 1b44bf34 (gap 6 receipt suggestions) | Task 01 statement data paths; Dev runtime not available for GUI | none (Development flag) |
| B2 | B | H4 semantics in statement and receipt flows: currency codes/symbols/ambiguity, zero-decimal currencies, localized dates, debit/credit, FX info; never invent rates or currencies | Sonnet | - | B1 | `clients/universal/src/services/ocr/`, `packages/finance-core/src/docintel/` semantics | Queued | - | - | D-9 FX model undecided | D-9 for ledger FX; read-only display within delegation |
| B3 | B | H5 fusion in the orchestrator: conditional primary/secondary selection, quality assessment, evidence comparison, conflicts, resource-aware fallback, timeouts/cancellation; measure accuracy, latency, memory, energy (old E3, D-21) | Sonnet | - | B1 | `packages/finance-core/src/docintel/fusion/`, `clients/universal/src/services/ocr/orchestrator/` | Queued | - | - | Latency; H9 says cooperative cancel only | D-21 for product enablement |
| B4 | B | H6 receipts/invoices: merchant, date, currency, subtotal, tax, discounts, tips, total, line items, invoice id; evidence-backed suggestions only; manual edit kept; never overwrite confirmed values; keep boxes in `receiptLinesFromPages` (old OCR B3, B6 / NLP F6 line items to NLP classification) | Sonnet | - | B1 | `clients/universal/src/services/ocr/`, `packages/finance-core/src/receipt/`, Rails receipt reconciler (read) | Integrated, Dev-only (`receiptSuggestionsEnabled`): `docintel/safety/receiptExtras.ts` (subtotal, tax, tip, discount, document number, line items; evidence = read well (confidence >= 0.8) + subtotal+tax+tip-discount=total within 1 minor unit, 0 for zero-decimal, exponent from currencies.json) -> `ShadowReceiptOutput.extras` -> `services/ocr/receiptSuggestions.ts` -> `pages/Receipt.tsx` FieldSuggestion/LineItemSuggestion. Currency only if the document names it; edited fields hide suggestions; ledgerWriteAuthorized false | finance-core receiptExtras 9; client receiptFieldSuggestions 22 | 8bf6c6be, 4f5fc660 (fix: vitest import); prior: 1b44bf34 | `packages/finance-core/src/receipt/**` shared with Performance/Task 01 receipt territory | none |
| B5 | B | H7 persistent privacy-preserving learning: corrections, merchant, repeated layouts, institution formats, field mappings, history, reset/delete, versioning, tenant isolation; migration prepared and tested, not shipped to Production (old OCR B5) | Opus design, Sonnet impl | - | B1, SQLite migrations dir claim, OD-6 coordination | `clients/universal/src-tauri/migrations` (claim before use) | Deferred | - | - | Migrations are immutable once shipped; Task 01 holds `db/schema.rb` | D-5; no Production migration without instruction |
| B6 | B | H8 matching in receipt and transaction flows: ranked candidates with reasons, confirm/reject/undo/reconsider, no cross-account leakage, no automatic merge of ambiguous records; reuse `ReceiptMatcher` and reconciliation services (old OCR B4) | Sonnet | - | B4 | `packages/finance-core/src/docintel/matching/`, UI file TBD | Integrated in the existing receipt duplicate guard: `receipt/reconcile.ts` (`rankReceiptCandidates` wraps `matchReceipt`; scope = same user + account set, fail closed; reasons: amount, currency, date distance, merchant, account, direction, reference, duplicate look-alike, existing confirmed link; `decideReconciliation` confirm/reject/undo/reconsider; ambiguous => `suggestedPick` null) -> `services/receipt.ts rankedCandidates` -> `pages/Receipt.tsx` + `components/ocr/ReconcileList.tsx`, 6 locales. Decisions are IN-SESSION only. NEEDS MIGRATION (not added; Task 01 owns db/schema.rb): a receipt_transaction_links table (user_id, receipt_ref, transaction_ids, state confirmed/rejected, decided_at) and an additive SQLite equivalent; Rails receipt_reconciler untouched | finance-core receiptReconcile 17 (incl. cross-user and cross-account), client receiptReconcileUi 1 + receiptCapture 53 total suite | see git log -- packages/finance-core/src/receipt/reconcile.ts |  Wrong attach pollutes records; read-only list first | D-20 |
| B-ux | B | Review UX: value, evidence crop, confidence, safety status, date range (D-13), per-field accept/edit, residual-risk wording (old OCR C1-C3, F3) | Opus design, Sonnet impl | - | B1 | `docs/architecture/ocr/`, `clients/universal/src/` components | Queued | - | - | No GUI verification until Dev app exists | D-10 for visibility beyond dev builds |

### E. OCR privacy and security

| ID | WS | Description | Model | Agent | Depends | Claims | Impl | Verify | Commits | Risks | Owner auth |
|---|---|---|---|---|---|---|---|---|---|---|---|
| E-rev | E | Reversible pieces of `OCR_TEXT_PROTECTION_PLAN.md`: step 1 log filtering of `lines`/`text`, step 2 minimization of new rows, step 3 optional storing flag, step 4 `encrypts` on Development, step 6 removal of `ocr_text`/`extraction` from the admin transfer catalog (prepared), step 8 tenant-isolation and logging tests; per-user and per-IP rate limits; no silent deletion (old OCR I1, I4) | Sonnet | claude-852f5f73-priv | none | as claimed by the agent (`app/` OCR controllers/models, tests) | In Progress | - | prior: e79f0907, b004ee22 | Admin transfer catalog may be touched by Task 01 (UNVERIFIED); no migration unless Task 01's `db/schema.rb` claim is respected | D-4 for existing-row handling (steps 5, 7, 9) and Production setting |
| E-rest | E | Existing-row backfill, retention, column drop (plan steps 5, 7, 9) | Opus | - | E-rev, D-4 | migrations | Blocked | - | - | Irreversible for existing rows | D-4 |
| E-mobile | E | Rust dependency warnings (7 cargo-audit warnings with no patch: chrono, proc-macro-error, zbus_names, zvariant, zvariant_derive, glib, one more); mobile OCR security review; compile/test Swift and Kotlin where supported | Sonnet | - | none | `clients/universal/src-tauri`, `tauri-plugin-billie-ocr` | Queued | - | prior: b004ee22 | Swift/Kotlin may not compile on this Mac | none |

### H. OCR performance and native ONNX

| ID | WS | Description | Model | Agent | Depends | Claims | Impl | Verify | Commits | Risks | Owner auth |
|---|---|---|---|---|---|---|---|---|---|---|---|
| H-memo | H | Architecture memo from H9 evidence: supervised workers, cancellation/timeouts, packaging, signing, memory limits, model integrity, startup, multi-document load, Apple Vision interop, WASM fallback; recommendation keeps WASM plus Apple Vision (old OCR D1) | Sonnet | claude-852f5f73-onnx | none | released | Implemented | Verified (doc review by lead; optional ort spike not run, needs network download) | b4475117 | RSS +45-51 % measured in H9 (not +25 %); onnxruntime-node ignores terminate | D-8 for phase 2 |
| H-proto | H | Isolated native-ONNX subprocess prototype behind a flag with automatic WASM fallback, only if policy permits; end-to-end comparison (old OCR D2, D3, E1, E2) | Sonnet | - | H-memo | `clients/universal/src-tauri`, `src/services/ocr/onnx/` (isolated) | Deferred | - | - | No large native dependency in Stable/Production without a release decision | D-8 |

### I. Development environment recovery

| ID | WS | Description | Model | Agent | Depends | Claims | Impl | Verify | Commits | Risks | Owner auth |
|---|---|---|---|---|---|---|---|---|---|---|---|
| I-env | I | Re-inspect `.env.local`, `services/identity-api/.env`, updater agent, Dev.app, :3000/:8100. State at 16:00: `.env.local` and identity `.env` exist (mode 600, written 15:45, both git-ignored); `gcloud` and `neonctl` signed in; another session runs `ops/dev-update.sh run --force`; status below | Haiku | coordination agent (inspection only) | none | none | In Progress (owned by the update session) | `ops/dev-update.sh status` | - | Do not restart services, do not run `ops/install-dev.sh`; no Production credentials in Development | none (authorized Development workflow) |
| I-smoke | I | After the commit is deployed per `status`: verify OCR/NLP flags, end-to-end smoke tests, GUI checks at acceptance points (old OCR G1, G2, F1-dev preview of OD-2) | Sonnet | - | I-env shows the commit deployed | `docs/qa/ocr/` | Blocked | - | - | Never say Dev updated before `status` shows it | none |

### J. Regression share (OCR side; NLP side and J-regress/J-deps in the companion registry)

| ID | WS | Description | Model | Agent | Depends | Claims | Impl | Verify | Commits | Risks | Owner auth |
|---|---|---|---|---|---|---|---|---|---|---|---|
| J-ocr | J | OCR browser tests, docintel suite, `WRONG=0` probe (`h3probe.test.ts`) before any `src/docintel` commit; blind-3 plan (old OCR F2, J1, J3, H2, H4) | Haiku | - | each B task | none | Queued | - | - | Shared `node_modules/.vite` cache across Vite servers | none |
| J-share | J | Participation in J-gate (see companion registry) | Sonnet | - | J-regress | none | Queued | - | - | - | none |

### Workstream 15: git, sync, deployment readiness

| ID | WS | Description | Model | Agent | Depends | Claims | Impl | Verify | Commits | Risks | Owner auth |
|---|---|---|---|---|---|---|---|---|---|---|---|
| G15-1 | 15 | Sync readiness (read-only): see "Git/sync readiness" below. Supersedes NLP A7 and OCR A3 | Sonnet | claude-852f5f73-coord | none | none | Implemented (inspection) | git commands below | - | Push needs the owner instruction and Render Auto-Deploy check | push: explicit owner instruction |
| G15-2 | 15 | Migration order and release readiness list (additive only; Task 01 first on `db/schema.rb`) | Sonnet | - | all migration tasks | none | Queued | - | - | - | Production migration: explicit owner instruction |
| G15-3 | 15 | Hand the owner a Production/Stable readiness statement after J-gate | Opus | lead | J-gate | none | Queued | - | - | - | Production deploy and Stable build: explicit owner instruction |

### Carried over from OCR continuous engineering (mapping)

| Old ID | Now |
|---|---|
| A1 (audit), B1 | B1 and the gaps list; audit finished earlier |
| A2, G1, I2, I3, I4, F1, J4 | Completed or Done, closed (history) |
| A3 push | G15-1 |
| A4 worktree fate | owner D-18 (companion registry) |
| B2, B3, B4, B5, B6 | B1/B2, B4, B6, B5, NLP F6 via B4 |
| C1-C3, F3 | B-ux |
| D1-D3, E1, E2 | H-memo, H-proto, H-proto; E3 selective re-recognition into B3 |
| F2, J1, J3, H2, H4 | J-ocr |
| G2 | I-smoke |
| H1 public corpus, H3 real documents | H1 stays Ready under J-ocr/blind-3 planning (public corpus, no downloads outside scratch); H3 real documents Blocked on D-2 |
| I1 | E-rev, E-rest |
| J2 Node pin | D-17 (owner) |

## Git/sync readiness (2026-12-08, read-only, nothing pushed)

- `ops/main-commit.sh lock claude-852f5f73-coord -- git fetch origin` run. `HEAD` = `origin/main` = `0989b3fb0166b4971967f8ffaf297a789fcc5ec5`; ahead 0, behind 0. The earlier "112 ahead" in the Phase II checkpoint no longer holds: the performance session pushed (`5e9f3e85..492d8bbc` per commit 0989b3fb) and `origin/main` now includes everything up to `0989b3fb`. Unpushed commits: **0**, so the authors/campaigns question is moot today (recent commits are all by `heyjyun`).
- Secret scan: gitleaks not installed. Pattern grep (AWS, private-key header, `sk-`, `ghp_`, Slack, Google API key, Neon `npg_`, URL with password) over the added lines of the last 60 commits found nothing. This is not a substitute for `ops/git-sync.sh push`, which runs its own scan before any push. `.env.local` and `services/identity-api/.env` are git-ignored (`git check-ignore` confirmed).
- Files over 5 MB tracked in HEAD: two copies of `NotoSansCJK-Report-Regular.ttf` (5,930,768 bytes) at `packages/reporting/assets/fonts/` and `public/reports-studio/fonts/`; both already in history.
- Policy that applies (docs/dual-mac/GIT_SYNC.md, docs/operations/AUTHORIZED_OPERATIONS.md): agents commit locally on `main` and never push without an explicit owner instruction; before every push fetch, check divergence, confirm Render Auto-Deploy is Off, then `ops/git-sync.sh push main` (plain push, never force). Production is Cloud Run (`billie-prod-rails`/`billie-prod-identity`) behind Cloudflare Worker `billie-prod-edge`; `ops/release.sh deploy` counts only with serving revision, 100% traffic, image digest and commit verified. Render `web` is a preserved fallback and `deploy-render-fallback` is never a release. A push to `main` does not deploy. An explicit owner instruction authorizes the named operation; `BILLIE_RELEASE_APPROVAL` is an optional label.
- Mac mini auth note (memory file): earlier today no Neon/gcloud/Render sign-in; now gcloud and neonctl are signed in (per lead). Render sign-in still UNVERIFIED, so the Render Auto-Deploy check is still not done from this machine.

## Development status (recorded at the end of the coordination run)

`ops/dev-update.sh status` at 15:55: committed main `abc57a1c` (build 1618, moved during this run), deployed none, Web :3000 200 from the runtime of 0989b3fb0166, identity :8100 down (recovery restarting it after exit status 1), last failure still the 14:10 `migrate: no .env.local`, recovery failures 1, commit trigger on. The update session's `run --force` is in progress; Development is NOT updated until `deployed:` shows the commit.

## Owner requests log

| Date | Request | Mapped to |
|---|---|---|
| 2026-12-08 | Phase III prompt (`NLP_OCR_PHASE3_OWNER_BRIEF.md`) sections 6, 9, 12, 13, 14, 15 | B1-B6, E-*, H-*, I-*, J-*, G15-* |

(Decision registry, overlap matrix and safe order: companion file.)

## Restart checkpoint (2026-12-08, coordination agent)

1. Read this file and `docs/progress/NLP_V2_PHASE3_CAMPAIGN.md` (owner-decision registry, overlap matrix, safe order), then `ops/main-commit.sh claims` and `git log --oneline -15`.
2. `ops/dev-update.sh status` at the coordination run: committed main `0989b3fb`, deployed none, Web :3000 down, identity :8100 down, last failure `migrate: no .env.local` at 14:10 (before the files appeared at 15:45), agent loaded, recovery attempt 1 failed at 15:52, another session running `run --force`. Re-check; do not interfere.
3. First wave running: `-ocrb1` (B1), `-priv` (E-rev), plus NLP-side `-sem`, `-regress`, `-lex`, `-deps`.
4. Update the row in the same commit as the work; release claims; never push, deploy, run `ops/install-dev.sh`, or touch the Stable app or Production.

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
