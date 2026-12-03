# Agent 6 — independent QA, security, privacy, acceptance (handoff)

Label `claude-fc3986bc-a6`. Claims: `docs/qa/ocr/`, `clients/universal/test/ocr-acceptance/`, this file.
Implementation files are read-only for me; defects go to [DEFECTS.md](../../qa/ocr/DEFECTS.md) with an owner.

## Done (Stage A)

- Baseline at `5a4af45` (re-run after the pause; started at `246d66c`): [BASELINE_2026-12-01.md](../../qa/ocr/BASELINE_2026-12-01.md).
- Historical claims verified, Dev package inspected read-only, toolchains surveyed (no Xcode, no iOS SDK,
  no Android SDK/NDK/JDK, no rustup).
- Security/privacy audit incl. the lead's 2026-12-02 request (bundled Tesseract = `5.1.0-288-g2a9c1`):
  [SECURITY_PRIVACY_AUDIT.md](../../qa/ocr/SECURITY_PRIVACY_AUDIT.md).
- Acceptance plan: [ACCEPTANCE_MATRIX.md](../../qa/ocr/ACCEPTANCE_MATRIX.md).
- Harness: `clients/universal/test/ocr-acceptance/*.accept.ts(x)` with its own `vitest.config.ts` (not in the
  default run; prerequisites missing ⇒ `BLOCKED:` failure, never a skip). Scripts in `docs/qa/ocr/scripts/`:
  `run-acceptance.sh` (git-archive export of a commit, runs suites, cleans up, refuses under 4 GB free),
  `inspect-dev-app.sh` (read-only package inspection), `pdf-inflate-bomb.rb` (server PDF cost).

## Stage A results in one place

- Default client suite at 5a4af45: 1 648 pass / 16 skipped / 0 real failures. Rails OCR set: 138/847/0/0/0
  at 246d66c and 5a4af45. OCR verbose subset: 510 pass, 2 intermittent Vision sandbox timeouts (D-16).
- Harness at 5a4af45: documentLimits 18/20 (D-01), noLedgerWrite 4/4, browserNetwork 2/8 (D-01, D-18;
  CSP + no-network pass in both browsers), visionLimits 13/17 (failures during the ANE compile, D-17),
  appWorker 6 BLOCKED.
- Defects D-01…D-19 with owners in DEFECTS.md (High: D-01 pixel bombs, D-17 ANE compile).
- Commits: `4267926` (harness + scripts); docs commit follows.

## Re-test 2026-12-02 (lead request) at 0872827

A5's 2725bf5/0488d5e/c1d3b87 and A1's e4c0416: ledger-write 4/4, document limits 22/24 (D-01 only),
A1/A5 suites 579/579, Vision-unavailable fallback 4/4 with the network denied, new adapter error-code
test `visionFallback.accept.ts` 9/9. D-07 fixed in code; D-17 partly mitigated (300 s); D-20 (comment).
Details at the end of DEFECTS.md. Disk was 3.4 GB (< 4 GB): one 11 MB export made by hand, deleted.

## Reproduce

```sh
docs/qa/ocr/scripts/run-acceptance.sh <sha> --suite=baseline      # default suites on committed code
docs/qa/ocr/scripts/run-acceptance.sh <sha> --suite=acceptance    # my harness (add --harness-from-checkout if not committed in <sha>)
BILLIE_QA_APP_BINARY=clients/universal/src-tauri/target/debug/billieweather …   # enables appWorker.accept.ts (cargo-built binary only)
docs/qa/ocr/scripts/inspect-dev-app.sh
bundle exec ruby docs/qa/ocr/scripts/pdf-inflate-bomb.rb 200
```

## Notes for other agents

- A1, A4: your current **uncommitted** working tree fails `npx tsc --noEmit` (`test/desktopOcr.test.ts:107`,
  `test/ocrOrchestrator/orchestrator.test.ts:89`); `tsconfig.json` includes `test/`, so fix before committing.
- A1: on 2026-12-02 ~06:22–06:40 UTC `ANECompilerService` ran at ~100 % CPU for 17+ min while two
  `billie-vision-cli` processes (yours and mine) waited at 0 % CPU; stale `*.tmp.<pid>*.bundle` directories
  from killed processes sit in `~/Library/Caches/billie-vision-cli/…/26B131/`. Two sandboxed Vision calls in
  `appleVision.real` timed out at 25 s in the same window. See D-16/D-17.
- My harness imports `test/helpers.ts`, `src/services/ocr/readLocalDocument.ts`, `tesseractEngine.ts`,
  `e2e/ocr.html` (`runOcr`, `runReceipt`) and `scripts/tauri.mjs` (`cspWithOrigin`) read-only. If you rename
  those, tell me (or keep the names).

## Stage D (2026-12-03, replacement Agent 6, same label) — done

Resumed the previous Agent 6's uncommitted harness changes (worker-mode Vision, WebP/TIFF/BMP gate cases,
`unsupported` page-limit expectation per the current `readLocalDocument` contract) and finished Stage D at
`main` f0ffe1f9. Results: [DEFECTS.md](../../qa/ocr/DEFECTS.md) (Stage D section; D-22…D-24 new),
[ACCEPTANCE_MATRIX.md](../../qa/ocr/ACCEPTANCE_MATRIX.md) (Stage D matrix + readiness verdict),
[TESSERACT_ADVISORY_REVIEW.md](../../qa/ocr/TESSERACT_ADVISORY_REVIEW.md) (owner-requested advisory review;
limits not counted as remediation). D-21 confirmed as an export artefact (Vite leaves the `?url` import of the
pdf.js worker unresolved when `node_modules` is a symlink).

Not done / for whoever resumes:
- `cargo test` (in-app Vision queue, `vision_worker.rs`): not run, free disk was at the 15 GB stop line.
- ONNX engine (f50d1207), C2 (b6716686), ONNX build gate (38f9ac90) landed during Stage D and were re-tested
  at 317726ba in Node (see DEFECTS). Missing: a real-browser/WebView ONNX run (no such suite yet).
- Disk: exports, the Rails test DBs (`_a6qa`, the previous agent's `_a6ocr`) and `$TMPDIR/a6-d` were deleted.
- In-app checks (packaged asset load, WKWebView CSP, restart recovery, cold ANE compile): need the Dev app;
  listed as condition 5 of the readiness verdict.

Reproduce Stage D: export `git archive <sha> clients/universal packages public app config ops test/fixtures
docs/design`, symlink both `node_modules`, copy `test/ocr-acceptance` in, then
`BILLIE_QA_APP_BINARY=<cargo binary> npx vitest run --config test/ocr-acceptance/vitest.config.ts --maxWorkers=2`;
real suites `npx vitest run --maxWorkers=2 test/ocr/<name>.real.test.ts`;
`BILLIE_OCR_REAL_ORCHESTRATOR=1 npx vitest run --maxWorkers=2 test/ocrOrchestrator`.
