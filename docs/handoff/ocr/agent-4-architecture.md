# Agent 4 handoff: OCR engine contract, orchestrator, capability controls

Label `claude-fc3986bc-a4`. Design: [docs/architecture/ocr/OCR_ARCHITECTURE.md](../../architecture/ocr/OCR_ARCHITECTURE.md),
decisions: [DECISIONS.md](../../architecture/ocr/DECISIONS.md).

## Claimed paths

`packages/finance-core/src/universal/ocr.ts`, `packages/finance-core/src/ocr/`, `packages/finance-core/test/ocrContract.test.ts`,
`clients/universal/src/services/ocrEngine.ts`, `clients/universal/src/services/ocrFeature.ts`,
`clients/universal/src/services/ocr/orchestrator/`, `clients/universal/test/ocrOrchestrator/`,
`clients/universal/test/ocrDeferral.test.ts` (not changed), `docs/architecture/ocr/`, this file; since 2026-12-02 also
`clients/universal/ocrAssets.ts` and `clients/universal/public/ocr-sw.js` (were unclaimed and unmodified).

## Status

| Step | State |
| --- | --- |
| 1. Contract v2 (`packages/finance-core/src/ocr/contract.ts`; optional v2 fields in `universal/ocr.ts`) | done, tested, committed |
| Architecture document + decisions (`docs/architecture/ocr/`) | done, committed |
| 2. Orchestrator (`clients/universal/src/services/ocr/orchestrator/`) | done, tested with fake engines |
| 3. Capability controls (`ocrFeature.ts`) | done, tested; env wiring is the lead's |
| 4. Facade integration (`ocrEngine.ts`) | done; existing consumers unchanged and their tests pass |
| 5. Fake-engine tests (`clients/universal/test/ocrOrchestrator/`) | done |
| Lead request: `onEvent` progress events (`engine`, `fallback`, `page`) through the facade | done, tested |
| QA D-01 / D-10: shared size policy (`finance-core/src/ocr/policy.ts`), enforced in the orchestrator | done in my files; callers need wiring (below) |
| QA D-17 / D-16 / D-07: not-answering hold, standby Tesseract, health gate, explicit fallback events, queueing | done, tested with fakes |
| QA D-05: mobile engines under orchestrator deadlines and cancellation | done, tested with a hanging fake plugin |
| QA D-04 / D-13: asset manifest with SHA-256 + verifying, versioned service worker | done, tested in a sandbox |

What is **integrated** (runs in the app when OCR is on): the orchestrator behind `initOcrEngine()` / `ocrEngine()` /
`registerOcrEngine()`, platform registration, flags (`OCR_ENABLED` now also requires one workflow and one engine family),
local statistics in `localStorage` key `billie.ocr.stats.v1`.

What is **built but not used yet**: per-workflow facades (`ocrEngine("receipt")` etc.; consumers still call `ocrEngine()`),
`ocrWorkflowEnabled()` for UI gating, `OcrStats.recordCorrection()`, `VISION_EMBEDS_TESSERACT_FALLBACK = false` mode,
`OcrOrchestrator.health()/status()` (no UI).

Behaviour notes for reviewers:

- Cancellation now rejects the facade's promise immediately with an `AbortError` (v1 Vision adapter used to resolve with
  `cancelled` page errors). The pipeline maps both to `ocr_cancelled`, `readLocalDocument` to `cancelled`.
- On macOS a failing `ocr_capabilities` probe now registers Tesseract instead of leaving OCR without an engine.
- Production: unchanged. `VITE_BILLIE_OCR_ENABLED` is unset there, so `OCR_ENABLED` is false, `ocrEngine()` is null and
  `initOcrEngine()` returns null without registering anything (`ocrDeferral.test.ts` plus the "entirely off" test).

## Commits

- `4e485f2` contract v2 + architecture docs
- `d9007aa` orchestrator, flags, facade, progress events, size policy, not-answering hold, asset manifest + service worker, tests

## Evidence (run from `clients/universal`, 2026-12-02)

| Check | Result |
| --- | --- |
| `npx vitest run --maxWorkers=2 test/ocrOrchestrator ../../packages/finance-core/test/ocrContract.test.ts` | PASS, 68 tests (+3 opt-in real-engine tests skipped); `ocrAssetIntegrity.test.ts` PASS, 9 tests |
| OCR-related suites + all finance-core tests (44 files, 793 tests) at load average 66 | 786 PASS, 4 FAIL by timeout (`featureLibrary` ×2, `receiptCapture` ×1, `universalImport` 20,000-row time budget) |
| The three failing files rerun serially (`--maxWorkers=1 featureLibrary receiptCapture universalImport`) | `receiptCapture`, `universalImport` PASS; `featureLibrary` PASS 11/11 when run alone (it and its page are another session's uncommitted work) |
| `npx tsc --noEmit` | PASS for everything except `test/_probe/probe.test.ts` (another session's untracked scratch file) |
| Whole Vitest suite in one run | NOT COMPLETED on 12-02 (machine overloaded by several concurrent full suites); the 12-01 run before the defect work was 1786 passed, 1 load-related failure |
| `vite build` with the new `ocr/manifest.json` emission | NOT TESTED (disk was at the stop line); the manifest function is unit-tested against the real asset files |
| Real engines through the orchestrator | BLOCKED (Vision model preparation failed on this Mac, D-17) |

## Defect status (QA, docs/qa/ocr/DEFECTS.md)

| Defect | What I did | Remaining (owner) |
| --- | --- | --- |
| D-01 | `OCR_DOCUMENT_POLICY` (25 MB, **50 MP**, 16 384 px side, pages receipt 5 / screenshot 5 / statement 50) + header parser for PNG/JPEG/WebP/GIF; orchestrator never hands an oversized image to an engine (page `too_large`) | A1: call `checkOcrImage` in the Tesseract path and decode HEIC/TIFF only under `maxImagePixels`; confirm 50 MP. Owner of `readLocalDocument.ts`: call `checkOcrImage` before passing an image on |
| D-10 | `checkOcrPageCount(pages, "receipt")` and orchestrator `too_large` for > 5 receipt pages | Owner of `readLocalDocument.ts` (A5?): check `pages.length` with `checkOcrPageCount` before reading text or rendering (today `pageLimit` is checked after `readPdfPages`) |
| D-17 / D-16 | Vision is held (60 s doubling to 10 min) when not answering; standby Tesseract reads at once; breaker untouched; `health()` checked before each attempt | A1: a cheap `ocr_vision_status` (ready / preparing / failed) so Vision's adapter can report `health() = unavailable` and no request ever waits for the deadline; in no-fallback mode map not-answering errors to page code `engine_unavailable` instead of `recognition_failed` |
| D-07 | All requests queue (concurrency 1); an adapter's silent switch to another engine is detected, announced with `fallback` + `engine` events, and holds Vision | none in my files |
| D-05 | Mobile engines get `ENGINE_DEADLINES.mobile`, immediate cancel acknowledgement, forced shutdown after grace, breaker fault | Plugin owner (unassigned): stop native work on cancel; Android `Tasks.await` with a timeout |
| D-04 / D-13 | `ocr/manifest.json` (SHA-256 SRI per asset, content-derived version) from `ocrAssets.ts`; `ocr-sw.js` caches per version, verifies every asset, deletes old versions | Real-browser run of the service worker: NOT TESTED (sandbox test only) |

## Open problems

- `test/privacy.test.ts` "no console logging or Rust print macros" fails in the working tree because of two
  `eprintln!` lines in Agent 1's **uncommitted** `src-tauri/src/ocr/vision_process.rs`. Not caused by this work; the
  committed tree is unaffected. Agent 1 should remove them before committing.
- Real-engine behaviour through the orchestrator: BLOCKED on this Mac. `test/ocrOrchestrator/realEngines.real.test.ts`
  (opt-in `BILLIE_OCR_REAL_ORCHESTRATOR=1`) failed in `beforeAll` with "Apple Vision could not prepare its models" (D-17).
  It is opt-in because a Vision preparation failure turns a whole suite red; Agent 1's `test/ocr/chain.real.test.ts`
  has the same exposure (it failed in one loaded full run and passed 7/7 alone).
- Full-suite runs were unreliable on 2026-12-02: up to four full Vitest suites from different sessions ran at once;
  `history.test.ts` (unrelated) failed under that load. Evidence below is the OCR-related suites, tsc and a build. The deadlines in `platformEngines.ts` are chosen to sit above each adapter's own
  limits so the orchestrator never cuts an adapter's chain short; real-run confirmation belongs to Agent 1 / Agent 6.

## Requests to the lead

- Env names to wire (OCR_ARCHITECTURE.md §4): `VITE_BILLIE_OCR_ENABLED` (existing), `VITE_BILLIE_OCR_WORKFLOWS`,
  `VITE_BILLIE_OCR_ENGINES`. Suggested `scripts/tauri.mjs` mapping, passed only when set:
  `BILLIE_OCR_WORKFLOWS → VITE_BILLIE_OCR_WORKFLOWS`, `BILLIE_OCR_ENGINES → VITE_BILLIE_OCR_ENGINES`. Values: comma lists,
  `all` or `none`. `vite.config.ts` test env needs no change (defaults reproduce today's behaviour).
- No change to `packages/finance-core/src/index.ts`: the contract is reachable through `./universal`.

## Requests to other agents

- Agent 1: when the Vision adapter no longer needs to embed Tesseract, flip `VISION_EMBEDS_TESSERACT_FALLBACK` in
  `orchestrator/platformEngines.ts` (or ask the lead); the orchestrator then does fallback, breaker and statistics for both.
  An adapter that can really stop work may implement `OcrEngineV2.cancel()/shutdown()` directly.
- Agent 3: an ONNX adapter implements `OcrEngineV2` (OCR_ARCHITECTURE.md §6) with `family: "onnx"`, registered in
  `platformEngines.ts`; `VITE_BILLIE_OCR_ENGINES` must include `onnx` for it to run.
- Agent 5: pass the workflow, `ocrEngine("receipt")` / `initOcrEngine("receipt")`, `"account_screenshot"`, `"scanned_pdf"`,
  and gate UI with `ocrWorkflowEnabled(workflow)` instead of `OCR_ENABLED`. The review layer can report corrections with
  `ocrStatistics()?.recordCorrection({ engine, documentType, languages }, fieldsShown, fieldsChanged)` (numbers only).
  Never compare confidences across engines: each page of a unified result names its engine.
