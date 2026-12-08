# OCR Stage H1 — Financial Document Intelligence: working log

Campaign brief: owner, 2026-12-08. Lead: Claude Code session `claude-451006f0` (Fable 5.2). Final report:
[OCR_STAGE_H1_REPORT_zh.md](OCR_STAGE_H1_REPORT_zh.md). Design: [DOCUMENT_INTELLIGENCE.md](../architecture/ocr/DOCUMENT_INTELLIGENCE.md).

This file is the checkpoint record: what exists, where, and how to resume. Every number in it comes from synthetic
documents or from the ten synthetic statements the real PP-OCRv6 engine read in Stage F.

## Where the work is

| Item | Location |
|---|---|
| Branch / worktree | `ocr-stage-h1` in `../BillieWeather-ocr-h1`, from `origin/main` `5e9f3e85` (authorized by the brief; never merged or pushed by the agent) |
| Code | `packages/finance-core/src/docintel/` (pure TypeScript, no dependencies, not wired into any product flow) |
| Tests | `packages/finance-core/test/docintel/*.test.ts` |
| Benchmark corpus (generators) | `packages/finance-core/test/docintel/corpus/` |
| Benchmark harness | `packages/finance-core/test/docintel/bench/`, results in `tools/ocr-bench/results/h1-*.json` |

Run: `cd clients/universal && npx vitest run ../../packages/finance-core/test/docintel` (after `npm ci` there).

## Synchronization findings (2026-12-08)

- Local `main` equalled `origin/main` (`5e9f3e85`); Stage F closed at `3b75a0be`, last Stage F code commit `f01c22f1`. Nothing was missing.
- This Mac had no `node_modules`, no OCR model files (`tools/ocr-bench/models/` absent, no `.venv`), and `core.hooksPath` was unset
  (the main-only hooks were not active). Engine-level benchmarks (`tools/ocr-bench/bench/run.py`) therefore cannot run here without
  fetching models; H1 measures everything after recognition instead, plus the committed real engine output.
- Baseline before any change (`npx vitest run` over finance-core, OCR, financial, railsOcr suites): 1,372 pass, 22 skipped, 3 fail.
  The 3 failures are jsdom UI tests (`test/financial/f5/receiptReview.test.tsx`, `recognitionStates.test.tsx`) where `localStorage` is
  undefined under this Mac's Node 26.13; they do not touch OCR parsing and fail identically without H1.

## Checkpoints

| Commit | Content |
|---|---|
| `a0c9a67d` | First working layer: IR, readings, layout, statement / receipt / list understanding, constraint solvers |
| `183ecdcf` | Tests on real PP-OCRv6 output (8/10 statements complete and proven, 0 rows accepted wrong), solver and reading unit tests, pipeline hand-off |
| `bbc0aeb0` | Development corpus (17 families, 408 cases), bench scorer, first defects (card sign frame, total incl. tip, skew) |
| `f012cfd2` | Document-level safety (unique segment ids, undated rows, lone columns), `corpus-safety.test.ts` |
| `e07acbed` | Design document; engine frozen here for the blind held-out run |
| `5a8de3ca` | Held-out corpus (13 families, 309 cases), written by an agent that never saw the engine |
| `2cf284af` | Blind held-out result: silent incorrect 9.6 % (106/1109 accepted values, 24 cases) |
| `8e9fdc3d` | Fixes for what the blind run exposed; both splits at 0 wrong accepted values; final result files |

## State at close (2026-12-08)

- 108 tests pass in `packages/finance-core/test/docintel`; `tsc --noEmit` reports nothing in these paths.
- The branch adds 44 files and modifies none; `git merge-tree main ocr-stage-h1` reports no conflict against local `main` on 2026-12-08.
- Not merged, not pushed, not wired into any product flow, not exported from the package index.
- Full client suite on this Mac: 491 failures, all in jsdom tests where `localStorage` is undefined under Node 26.13 (489) or
  that depend on it (2); none in finance-core, and the branch touches no file those tests read.
- Results: `tools/ocr-bench/results/h1-dev.json`, `h1-heldout.json` (after fixes), `h1-heldout-blind-e07acbed.json` (blind), `h1-perf.json`.
- Open work and owner decisions: see the final report.

