# OCR continuous engineering campaign: task registry

Follow-on to OCR H1-H10 (final report `docs/progress/OCR_H3_H10_FINAL_REPORT_zh.md`, master record
`docs/progress/OCR_H3_H10_MASTER_CAMPAIGN.md`). Led by `claude-fccdda19` (Opus) in the primary checkout on `main`
through claims; coordination label `claude-fccdda19-coord`. This file is the restart-safe registry. Facts read on
2026-12-08 (HEAD f2ddf009; 79 commits ahead of origin/main; H3-H10 merged locally at cbb8d101). Anything not read is
marked UNVERIFIED.

## Ground rules (binding)

- `main` only; no branch, no worktree. The worktree `../BillieWeather-ocr-h1` (branch `ocr-h3-h10`) and the
  `../BillieWeather-fie-v2*` worktrees belong to other sessions: do not touch them. Its removal is owner decision D-18.
- Financial safety: fail closed; `ledgerWriteAuthorized` and `autoActionAuthorized` stay false; nothing writes to the
  ledger without user review. Safety policy is never weakened to raise coverage.
- Synthetic or public data only unless the owner authorizes real documents (D-2). No real-document claims.
- No push (D-1), no deploy, no migration without claiming `db/schema.rb` / `clients/universal/src-tauri/migrations`.
- Node is pinned: `mise exec node@24.15.0 -- ...` (default Node 26 breaks jsdom tests, D-17).
- Evaluation discipline: dev, heldout, blind-1 and blind-2 are known data. Any unseen-document claim needs a blind-3
  written by an agent that has not read the implementation, run once on a frozen commit.
- A Development runtime does not exist on this Mac (`ops/dev-update.sh status`: agent not loaded; :3000/:8100 down).

## States

Queued, Ready, In progress, Under review, Testing, Completed, Blocked, Deferred, Superseded.

## Workspace column

`main` = primary checkout via claims. Other values name where work happens. UNVERIFIED notes mark facts not checked.

## Task table

### A. Handoff recovery (H9 status, reports, sync)

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Workspace | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A1 | OCR integration audit: what of H1-H10 is wired into product workflows vs library only; confirm H9 report is committed and consistent with the final report | Owner A/B | P0 | Sonnet | Sonnet audit agent (running) | none | read-only | main | In progress | - | - | - |
| A2 | Verify all stage reports (H1-H10 in Chinese, F) and `OCR_H3_H10_MASTER_CAMPAIGN.md` section 11 vs final report D-1..D-22 are consistent; fix stale statements (master record section 4 says 45 ahead; now 79; H9 "not started" in section 2 while H9 is done) | Owner A | P1 | Haiku | - | none | `docs/progress/OCR_H3_H10_MASTER_CAMPAIGN.md` | main | Completed | - | this docs commit ("OCR A2" message; the hash is in `git log`, not self-referenced) | - |
| A3 | Push blocker D-1: the policy requires confirming Render Auto-Deploy is Off in the dashboard before any push; no CLI/credential exists here. Record the blocker; do not bypass; ask owner for the dashboard confirmation or an explicit push instruction | Final report D-1 | P1 | Opus | lead | owner | none | main | Blocked | - | - | Owner: Render dashboard confirmation / instruction |
| A4 | Decide fate of the worktree `../BillieWeather-ocr-h1` and branches `ocr-stage-h1`, `ocr-stage-h2`, `ocr-h3-h10` after merge verification (D-18); no deletion by us | D-18 | P3 | Haiku | - | D-1, owner | none | main | Deferred | `git branch --merged main` | - | Owner D-18 |

### B. Product integration of H1-H10 capabilities into real workflows

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Workspace | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| B1 | Integration map: for each capability (layout H3, semantics H4, fusion H5, receipt H6, learning H7, matching H8, safety H2) list entry points, current consumers and the missing wiring (statement import `universalImport.ts`/`createOcrDraft`, receipt path `receiptLinesFromPages`, Rails `receipt_reconciler.rb`) | Owner B; final report sec 21 | P0 | Sonnet | = A1 | A1 | read-only | main | In progress (gap #1 fixed: panel gate; gap #6 done: receipt review shows H6 values the safety layer verified as "Suggested: value - Use", Development gate `receiptSuggestionsEnabled()`, never auto-applied, no currency guessed, merchant fills empty only; not browser-verified, no real engine in a browser) | shadowSafetyGate.test.ts (4), receiptFieldSuggestions.test.ts (10), receiptFieldSuggestionsForm.test.tsx (3), shadow.test.ts (+1) | 684f508f (gap #1), 1b44bf34 (gap #6); neither is in a Development runtime, none on this Mac | - |
| B2 | Statement import: feed H3/H4 understanding into the import preview as read-only candidates, user confirms (ledger untouched until existing review flow) | Owner B | P1 | Sonnet | - | B1, F1 | `clients/universal/src/services/` import files (claim after B1 names them) | main | Queued | vitest import tests | - | B1 |
| B3 | Receipt path: keep boxes for H6 (receipt path drops boxes in `receiptLinesFromPages`), surface totals/date through review | Owner B; master sec 6 | P1 | Sonnet | - | B1, F1 | `clients/universal/src/services/ocr/`, `packages/finance-core/src/receipt/` (shared) | main | Queued | vitest | - | B1 |
| B4 | H8 matching suggestions into the reconcile workflow (read-only list first, D-20) | D-20 | P2 | Sonnet | - | B1, C1 | `packages/finance-core/src/docintel/matching/` read; UI file TBD | main | Queued | - | - | D-20 |
| B5 | H7 learning persistence (local SQLite migration) | D-5 | P3 | Opus | - | owner D-5, claim migrations dir | `clients/universal/src-tauri/migrations` | main | Deferred | - | - | Owner D-5; migration coordination |
| B6 | NLP line-item classification from `ReceiptUnderstanding.lineItems` | NLP follow-up 6 | P3 | Sonnet | - | B3, NLP Phase II F6 | `packages/finance-core/src/nlp/` | main | Deferred | - | - | B3 |

### C. OCR review UX

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Workspace | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| C1 | Review screen design: show value, evidence crop, confidence, safety status, date range (D-13), and per-field accept/edit; no auto-accept | Owner C; D-10, D-13 | P1 | Opus | - | B1 | design doc `docs/architecture/ocr/` (claim) | main | Ready | - | - | - |
| C2 | Implement review UX components behind the Development-only flag | Owner C | P2 | Sonnet | - | C1 | `clients/universal/src/` components (claim) | main | Queued | component tests | - | C1 |
| C3 | Extend the read-only safety panel (current: import preview and receipt page, dev builds only) | Final report sec 21 | P2 | Sonnet | - | C1 | existing panel files (UNVERIFIED names; claim after B1) | main | Queued | 6 existing panel tests + new | - | C1 |

### D. Native ONNX runtime integration

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Workspace | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| D1 | Decision memo from H9 evidence (M6 only, synthetic): native 1 thread x0.51, 3 threads x0.24, text identical 30/30, peak RSS +45-51%, Core ML MLProgram 1.9x slower than CPU, `RunOptions.terminate` ignored by onnxruntime-node 1.31.1 (cooperative cancel about 60 ms), recognition batch size changes text. Recommend: prototype subprocess, CPU, 2-4 threads, batch 1, keep WASM fallback | Owner D; D-8; `OCR_STAGE_H9_REPORT_zh.md` | P1 | Opus | - | A1 | `docs/architecture/ocr/` memo | main | Ready | - | - | - |
| D2 | Prototype: native runtime as subprocess behind a feature flag with automatic WASM fallback; no replacement of the WASM path | D-8 | P2 | Sonnet | - | D1, owner D-8 | `clients/universal/src-tauri`, `clients/universal/src/services/ocr/onnx/` | main | Queued | `cargo test`, vitest | - | D-8 (owner); other OSes untested |
| D3 | Release-matrix impact (bundle size, signing, other platforms) | D-8; Stage F OD-8 | P3 | Haiku | - | D1 | docs | main | Queued | - | - | - |

### E. Engine configuration

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Workspace | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| E1 | PP-OCRv6 small vs tiny: measure speed, memory, accuracy on the synthetic bench; select the default per device class | Owner E | P1 | Sonnet | - | none | `tools/ocr-bench/` results (claim) | main | Ready | bench harness | - | models are git-ignored, present on this Mac per master record (UNVERIFIED now) |
| E2 | Apple Vision vs PP-OCR as the Mac statement engine (D-7): compare on public documents; no real data | D-7 | P2 | Sonnet | - | E1, H1 | `tools/ocr-bench/` | main | Queued | - | - | D-2 for a final decision |
| E3 | Selective re-recognition of disputed regions (D-21): region crop to a second engine only where fusion flags disagreement | D-21; H5 | P2 | Sonnet | - | E2 | `packages/finance-core/src/docintel/fusion/`, `clients/universal/src/services/ocr/orchestrator/` | main | Queued | - | - | D-7, D-21 |

### F. Financial safety

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Workspace | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| F1 | Fail-closed gate review: every integration path (B2, B3, B4) must pass through `safety/` decisions; add an invariant test that no code path sets `ledgerWriteAuthorized` or `autoActionAuthorized` true | Owner F; D-3 | P0 | Sonnet | - | none | `packages/finance-core/test/docintel/safety/` (claim) | main | Done (source-scan invariant; behavioural check already in safety/shadow.test.ts) | safety/invariants.test.ts (3) | 684f508f | - |
| F2 | Run the H3 probe rule: `WRONG=0` on dev, heldout, blind before any commit touching `src/docintel` | Master sec 10 | P0 | Haiku | - | none | none | main | Ready | `h3probe.test.ts` | - | - |
| F3 | Residual-risk wording in the review UI (D-13 date-order-preserving misreads) | D-13 | P2 | Sonnet | - | C1 | with C | main | Queued | - | - | - |

### G. GUI acceptance

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Workspace | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| G1 | Record state: no Dev app on this Mac, update trigger off, :3000/:8100 down. No GUI check was ever made (final report sec 22). Do not claim Development updated until `ops/dev-update.sh status` shows the commit | CLAUDE.md; D-22 | P1 | Haiku | - | none | this file | main | Completed (recorded) | `ops/dev-update.sh status` | this commit | - |
| G2 | GUI acceptance script for the safety panel and review UX, to run on a Mac with Development runtime (browser Vite preview on :1420 is an alternative for the web client; UNVERIFIED it shows the panel) | D-22 | P2 | Sonnet | - | C2 | `docs/qa/ocr/` | main | Blocked | - | - | D-22: Development environment elsewhere |

### H. Real-document validation

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Workspace | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| H1 | Public-document corpus: collect or synthesize public sample statements and receipts (licences recorded), multiple languages | Owner H | P1 | Sonnet | - | none | `tools/ocr-bench/` public corpus dir (claim) | main | Ready | - | - | no downloads of untrusted binaries outside scratch |
| H2 | blind-3: independent author, frozen commit, one run | D-19 | P2 | Sonnet (independent) | - | algorithm freeze | `tools/ocr-bench/corpus/` | main | Queued | - | - | freeze |
| H3 | Real redacted documents offline evaluation | D-2 | P1 | Opus | - | owner D-2 | none | main | Blocked | - | - | Owner authorization (D-2) |
| H4 | Post-blind-2 coverage families at 0% (date-last column, two-column landscape, date-group subtotals, carried-forward pages, newest-first, Thai); card-summary identity for section signs | Final report sec 33 | P2 | Opus | - | H2 for any claim | `packages/finance-core/src/docintel/` (claim) | main | Queued | h3probe WRONG=0 | - | blind-3 for claims |

### I. Privacy and security

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Workspace | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| I1 | `finance_receipts.ocr_text` stored in plaintext in Production DB and synced like ledger data: execute the H10 protection plan in order (stop writing, then handle existing rows; existing-row handling is irreversible) | D-4; H10 report | P1 | Opus | - | owner D-4 | `app/` writers (UNVERIFIED: H10 found no code in `app/` reading the column), migrations | main | Blocked (owner D-4) | Not started: no schema or storage change. Admin transfer reviewed (not a leak, see I4) | - | Owner D-4; Rails test DB |
| I2 | Local Rails test database on this Mac so log filter and tenant-isolation tests run | D-6 | P1 | Haiku | - | owner D-6 | none (env) | main | Done (test DB works) | `mise exec -- bin/rails test test/integration/finance_browser_ocr_test.rb`: 5 tests pass, incl. a new real request and SQL log canary test (e79f0907) | e79f0907 | - |
| I3 | `cargo audit` and `bundler-audit` runs | Final report sec 30 | P2 | Haiku | - | tools installed? | none | main | Done | bundler-audit (user gem): websocket-driver 0.9.1 had 2 High advisories, bumped to 0.9.2 (b1a99cfe), now clean. cargo-audit: serde_json 1.0.154 had 3 advisories, bumped to 1.0.157 (01bbf17e), now 0 vulnerabilities; 7 warnings remain (chrono, proc-macro-error, zbus_names, zvariant, zvariant_derive unmaintained; glib VariantStrIter unsound; one more), no patch fix | b1a99cfe 01bbf17e | Run `~/.cargo/bin/cargo-audit audit` and `/Users/helloworld/.local/share/gem/ruby/4.0.0/bin/bundler-audit check --update` |
| I4 | Account isolation review for any new path (user_id scoping in Rails; local SQLite per user) | Owner I | P1 | Sonnet | - | B1 | none (report) | main | Done (Rails) | New test/integration/receipt_isolation_test.rb (9 tests): no isolation hole across web, /api/client/v1, capture tokens, second signed-in account, tax document slot, file read, link, decisions; no receipt DELETE route exists. Admin account-sync includes ocr_text but is developer-only, limited to 4 official emails, production export needs a reviewed synthetic digest: not a leak, owner may drop ocr_text from the catalog (plan step 6). Mobile plugin base64 cap added (b004ee22; native Swift/Kotlin not compiled here). Local SQLite per user not reviewed | e79f0907 b004ee22 | Owner: D-4, catalog ocr_text; other known low items: receipt endpoint rate limit per IP only, first receipt line (merchant) appears in audit SQL logs |

### J. Regression and build

| ID | Description | Source | Pri | Model | Agent | Depends | File ownership | Workspace | Status | Tests | Commits | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| J1 | Baseline regression on HEAD: `tsc --noEmit`, vitest full (Node 24.15.0), docintel suite, `cargo test` | Owner J | P0 | Haiku | - | none | none | main | Ready | last known: tsc clean, vitest 4274 passed / 0 failed / 16 skipped at cbb8d101 | - | - |
| J2 | Pin Node 24.15.0 as the toolchain (D-17) in a way the repo supports (`mise.toml`/`.tool-versions`: UNVERIFIED which exists) | D-17 | P2 | Haiku | - | owner D-17 | toolchain file (claim) | main | Deferred | - | - | Owner D-17 |
| J3 | Regression after each of B/C/D/E tasks | Owner J | P1 | Haiku | - | each task | none | main | Queued | - | - | - |
| J4 | `Invalid workerSrc type` once in browser.real.test.ts (scanned-statement.pdf) in a full baseline run: NOT reproduced (isolated x5, 3 in parallel, full suite x1, cold/stale/partial Vite dep caches with the real OCR page: all pass, scanned [1,2]); `vite build` bundles pdf.worker.min as a hashed asset and the `?url` chunk exports its string path, so the app is unaffected; no code change. Only a non-string `?url` default can raise it (pdfRaster.ts:8). Transient dev-server dep-cache race suspected (node_modules/.vite is shared by every Vite server), UNVERIFIED. Re-open with the failing log if it recurs | Owner J | P2 | Sonnet | claude-fccdda19-pdf | none | none | main | Completed (not reproduced) | tsc: only others' test/nlpL4.test.ts errors; test/ocr 477 passed, browser.real 13/13 | - | - |

## Open owner decisions (carried from the final report)

D-1 push; D-2 real documents; D-3 auto-ledger (keep off); D-4 `ocr_text`; D-5 learning store; D-6 Rails test DB;
D-7 Mac engine; D-8 native ONNX prototype; D-9 FX data model; D-10 panel visibility; D-11 more validated scripts;
D-12 policy `strict`; D-13 date-order risk; D-14 `acceptRepairs`; D-15 external AI; D-16 hooks path; D-17 Node pin;
D-18 worktree removal; D-19 blind-3; D-20 matching UI; D-21 selective second engine; D-22 Development runtime.
Details: `docs/progress/OCR_H3_H10_FINAL_REPORT_zh.md` section 31.

## Owner requests log

Append future incremental requirements here, one row each, and map them to task IDs.

| Date | Request | Mapped to | Status |
|---|---|---|---|
| 2026-12-08 | Workstreams A-J as listed above; Render Auto-Deploy blocker under A | all | recorded |

## Restart checkpoint

1. Read this file, `docs/progress/OCR_H3_H10_FINAL_REPORT_zh.md` (sections 21-22, 28-34) and the latest entries of
   `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md`. Run `ops/main-commit.sh claims` and `git log --oneline -15`.
2. Run `ops/dev-update.sh status`; as of 2026-12-08 there is no Development runtime on this Mac.
3. Baseline: `cd clients/universal && mise exec node@24.15.0 -- npx vitest run ../../packages/finance-core/test/docintel`
   and `npx tsc --noEmit`.
4. Pick a Ready task whose file ownership is free; claim with `ops/main-commit.sh claim <label> <paths>`; update this
   file's Status and Commits in the same commit as the work; release claims at the end.
5. Never: push, deploy, write to the ledger, use real documents, relax the safety policy, touch the other sessions' worktrees.
6. Automatic resume after a usage limit has not been set up; restart from this file.

### Where to resume (updated 2026-12-08, end of the first session)

- State: 33 commits since f2ddf009, `main` 112 ahead of `origin/main`, nothing pushed, nothing deployed, no Development
  runtime on this Mac (`.env.local` and `services/identity-api/.env` missing). Chinese report:
  `docs/progress/OCR_CONTINUOUS_ENGINEERING_REPORT_zh.md`; its final-gate line is a placeholder until the Haiku gate result.
- Agents finished: A1 audit (Sonnet), B1 gaps 1 and 6 (Sonnet), F1 invariant (Sonnet), I2/I3/I4 privacy, isolation, audits
  (Sonnet and Haiku), J4 pdf investigation (Sonnet), A2 record fix (Haiku). No agent is running for this campaign.
- Next, in order: J1 baseline and F2 H3 probe (Haiku); B1 remaining gaps then B2 and B3 (Sonnet); C1 review design (Opus);
  D1 native ONNX memo (Opus; recommendation is to keep WASM plus Apple Vision for now); E1 small vs tiny; H1 public corpus.
- Blocked on the owner: D-1 push (and Render Auto-Deploy check), D-2 real documents, D-4 `ocr_text`, D-5, D-8, D-18, D-22,
  removing `ocr_text` from the admin transfer catalog.
