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

## Open / next (Stage D)

- D-21 (lead note): real-browser PDF rendering fails on exports with symlinked `node_modules` (pdf.js
  `workerSrc`). For browser runs that render PDFs use a real `node_modules` in the export (disk permitting) or
  the checkout at a recorded clean commit; verify the cause myself before calling it an artefact.

- Run `appWorker.accept.ts` with a cargo-built binary once cargo is allowed for me (or A1 provides the path).
- Run `railsBrowser.real` against a disposable Rails test server; WKWebView-in-app CSP check needs Stage E.
