# OCR H3–H10 master campaign record

Durable state of the campaign the owner authorized on 2026-12-08 (stages H3–H10, one coordinated campaign). A new
session resumes from this file, not from conversation history. Session label: `claude-451006f0`.

Last updated: 2026-12-08 (campaign start).

## 1. Current stage

**H3 (Universal Document Layout Intelligence): research started.** Nothing of H3–H10 is implemented yet.

## 2. Stage status

| Stage | Status | Notes |
| --- | --- | --- |
| H1 | done, merged into local `main` (`06927d90`) | report `OCR_STAGE_H1_REPORT_zh.md` |
| H2 | done on `ocr-stage-h2` (`6828eddc`); `main` merged into it (`bf15a51a`); regression of the merge in progress | merge into `main` authorized by the H3–H10 brief, pending that regression |
| H3 | in progress | see section 6 |
| H4 | not started | depends on H3 sections (per-section currency) and on `lexical.ts` |
| H5 | not started | no OCR model files on this Mac yet; fetch first |
| H6 | not started | |
| H7 | not started | |
| H8 | not started | reuse `receipt/match.ts`; Rails reconciler is shared territory |
| H9 | not started | Stage F lab numbers exist; no `ort` crate in src-tauri |
| H10 | not started | `finance_receipts.ocr_text` is plaintext and synced |

## 3. Dependency graph

```
H3 layout (sections, grid, inherited dates) ──► H4 semantics (per-section currency, era dates, direction)
        │                                              │
        ├──► H6 receipts/invoices (uses H3 rows, H4 amounts/terms)
        │                                              │
        └──► H2 safety re-evaluated on every stage ◄───┘
H5 fusion  : needs OcrResult from >= 2 engines; independent of H3/H4 code, consumes their constraints for candidate ranking
H7 feedback: needs stable IR field ids (H3/H4/H6 done first)
H8 matching: needs FinancialDocument (H3/H4/H6) and existing receipt/match.ts
H9 native ONNX: independent (src-tauri, tools/ocr-bench); can run any time
H10 security: analysis can run any time; implementation after H7/H8 define what state is stored
Final: cross-stage integration + regression on the integrated commit
```

Module ownership inside this campaign (all under `packages/finance-core/src/docintel/` unless noted):

| Module | Stage | Owner |
| --- | --- | --- |
| `layout.ts`, `table.ts` (new), `statement.ts` | H3 | Fable |
| `lexical.ts`, `semantics/` (new) | H4 | Fable design, Sonnet tables/terms |
| `fusion/` (new) | H5 | Fable |
| `receipt.ts` | H6 | Fable design, Sonnet where routine |
| `feedback/` (new) | H7 | Fable design, Sonnet implementation |
| `matching/` (new) | H8 | Fable |
| `clients/universal/src-tauri` native ORT, `tools/ocr-bench` | H9 | Fable design, Sonnet bridge, Haiku runs |
| security tests, storage protections | H10 | Fable threat model, Sonnet tests |
| `safety/` | H2, kept | Fable; policy is not weakened to raise coverage |

## 4. Repository state (verified 2026-12-08 by a Haiku agent)

- Main checkout `/Users/helloworld/Documents/Develop/BillieWeather`, branch `main`, **37 ahead of `origin/main`, 0 behind**.
  Untracked `tools/nlp-bench/` there belongs to session `claude-f4e13327`: do not touch.
- Worktree `/Users/helloworld/Documents/Develop/BillieWeather-ocr-h1`, branch `ocr-stage-h2`. The campaign continues
  here (owner-authorized isolation); completed stages are merged into `main` through `ops/main-commit.sh lock`.
- `core.hooksPath` is not set on this Mac. Default Node is 26.13.1; the pinned one is 24.15.0
  (`mise exec node@24.15.0 -- ...`).
- Other sessions' claims (do not edit): `.mailmap`, `docs/handoff/task-01/*`, `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md`
  (claude-1aaecdfc); `tools/nlp-bench`, `packages/finance-core/{schema,src,test,fixtures}/nlp`, `app/services/finance/nlp`,
  `docs/architecture/nlp-v2` (claude-f4e13327).
- Open question to OCR in the coordination file (line 175): does any H-stage integration write finance rows, add a
  migration, or write local SQLite that syncs into finance rows? **Answer so far: no.** Tell them before adding either.
  FIE V2 reads `packages/finance-core/schema/currencies.json`; note any change to it there.

## 5. Blockers

| Blocker | State |
| --- | --- |
| Push of `main` | Policy (docs/dual-mac/GIT_SYNC.md, RELEASE_WORKFLOW.md) requires confirming in the **Render dashboard** that Auto-Deploy is Off before every push. No CLI/API check is documented; `render` and `gh` are not installed; no Render credential is on this Mac. `render.yaml` sets `autoDeployTrigger: "off"` but the docs say the dashboard setting is the one that counts. Not bypassed. Work stays local. |
| OCR model files | None on this Mac. `clients/universal/src/services/ocr/onnx/models/fetch-models.mjs` and `tools/ocr-bench/bench/fetch_models.py` fetch them (hash-locked) from modelscope. Needed for H5 and H9. |
| Real documents | None authorized. All evaluation is synthetic unless the owner provides data. |

## 6. Existing capabilities to reuse (discovery, Sonnet agent, 2026-12-08)

- Engines: Apple Vision (Rust `src-tauri/src/ocr.rs` + Swift `src-tauri/ocr-apple`), PP-OCRv6 small via onnxruntime-web
  in a worker (`clients/universal/src/services/ocr/onnx/`), Tesseract.js disabled since Stage F1, Rails `local_ocr.rb`.
  Orchestrator `services/ocr/orchestrator/` is a fallback chain: no fusion today.
- The receipt path drops boxes (`receiptLinesFromPages`); the statement path (`universalImport.ts` → `createOcrDraft`)
  keeps the full `OcrResult`.
- Matching: `packages/finance-core/src/receipt/match.ts` (`matchReceipt`), Rails `receipt_reconciler.rb` (shared territory).
- Saved state: SQLite `import_templates`, `merchant_rules*`, `receipts.confirmed_fields`. No OCR-correction store.
- Native ONNX: Stage F lab measured x0.51 latency at 1 thread and x0.24 at 3 threads, +25 % RSS; deferred as OD-8
  (release-matrix task). `tools/ocr-bench/runners/onnx.ts` uses onnxruntime-node.
- Hardware: Apple M6, 12 cores, 16 GB, macOS 27.2.1; cargo 1.100.0.

## 7. Model assignments so far

| Work | Model | Tokens (measured) |
| --- | --- | --- |
| Repository verification, push-policy reading | Haiku | 56,134 |
| Capability discovery for H5/H7/H8/H9/H10 | Sonnet | 64,457 |
| Merge of `main` into `ocr-stage-h2` and full regression | Sonnet | running |
| H3 architecture and research | Fable | not measurable in-session |

## 8. Evaluation data discipline

`dev`, `heldout` and `blind-1` are all known regression data now. Every new claim about unseen documents needs a new
blind set written by an agent that has not read the implementation, run once on a frozen commit, result preserved.

## 9. Next executable tasks

1. Read the result of the merge regression; if 0 failed, merge `ocr-stage-h2` into `main`
   (`ops/main-commit.sh lock claude-451006f0 -- git merge --no-ff ocr-stage-h2`).
2. H3: per-family failure analysis on `blind-1` (probe in progress), then the table/section front-end.
3. In parallel (independent): fetch models and reproduce the Stage F native-ONNX numbers (H9, Haiku/Sonnet).

## 10. Recovery instructions

- Tests: `cd clients/universal && mise exec node@24.15.0 -- npx vitest run ../../packages/finance-core/test/docintel`.
- H2 evaluation: `H2_BENCH=known|blind H2_BENCH_WRITE=1` on `.../test/docintel/safety/bench.test.ts`.
- Automatic resume after a usage limit has **not** been set up or tested on this Mac. Restart from this file.
- Rules that always hold: no ledger writes, no Production action, no force-push, no co-author trailers, synthetic data only.

## 11. Deferred owner decisions (running list; consolidated in the final report)

| ID | Stage | Decision | Recommendation |
| --- | --- | --- | --- |
| D-1 | all | Push `main` | Confirm Render Auto-Deploy Off in the dashboard, then `ops/git-sync.sh push main` |
| D-2 | all | Authorize real (redacted) documents for evaluation | Yes; the largest missing evidence |
| D-3 | H2 | Automatic ledger acceptance | Keep off |
