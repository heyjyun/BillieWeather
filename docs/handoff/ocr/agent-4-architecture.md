# Agent 4 handoff: OCR engine contract, orchestrator, capability controls

Label `claude-fc3986bc-a4` (resumed 2026-12-03 by a replacement session after a usage limit). Design: [docs/architecture/ocr/OCR_ARCHITECTURE.md](../../architecture/ocr/OCR_ARCHITECTURE.md),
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
- `77767d8` per-workflow gating in the consumers (receipt.ts, universalImport.ts, documentInput.ts, Receipt/Import/AddSync pages)
- `d9007aa` orchestrator, flags, facade, progress events, size policy, not-answering hold, asset manifest + service worker, tests

## Evidence (run from `clients/universal`, 2026-12-02)

| Check | Result |
| --- | --- |
| `npx vitest run --maxWorkers=2 test/ocrOrchestrator ../../packages/finance-core/test/ocrContract.test.ts` | PASS, 68 tests (+3 opt-in real-engine tests skipped); `ocrAssetIntegrity.test.ts` PASS, 9 tests |
| OCR-related suites + all finance-core tests (44 files, 793 tests) at load average 66 | 786 PASS, 4 FAIL by timeout (`featureLibrary` ×2, `receiptCapture` ×1, `universalImport` 20,000-row time budget) |
| The three failing files rerun serially (`--maxWorkers=1 featureLibrary receiptCapture universalImport`) | `receiptCapture`, `universalImport` PASS; `featureLibrary` PASS 11/11 when run alone (it and its page are another session's uncommitted work) |
| `npx tsc --noEmit` | PASS for everything except `test/_probe/probe.test.ts` (another session's untracked scratch file) |
| Whole Vitest suite, `git archive HEAD` export of `b3e3e32` (node_modules symlinked), `--maxWorkers=2`, load ≈ 2 | 166 files: 163 passed, 1 failed, 2 skipped. 1940 tests: **1932 passed, 1 failed, 7 skipped**, 346.65 s. The failure is `test/ocr/browser.real.test.ts > scanned-statement.pdf` ("Invalid `workerSrc` type" from pdf.js in `pdfRaster.ts`), an artefact of the export: it also fails there with `ocrAssets.ts` and `ocr-sw.js` reverted to their pre-change versions and with the checkout's working OCR sources copied in, while the same file passes 13/13 (1 skipped) in the checkout. The Vite dev server's `?url` import of the pdf.js worker does not survive a symlinked `node_modules` |
| `vite build` with the new `ocr/manifest.json` emission | PASS (see follow-ups) |
| Real engines through the orchestrator | BLOCKED (Vision model preparation failed on this Mac, D-17) |

## 2026-12-03 (replacement Agent 4, same label): CI fixes and Stage C2 completion

| Item | Commit | Result |
| --- | --- | --- |
| (a) Rust `tests/vision_worker.rs::a_worker_whose_app_is_gone_stops_itself` failing on hosted macOS | `391f5cb0` | Cause: a non-interactive `sh` gives a background job `/dev/null` as stdin unless redirected, so the worker read an empty image and exited at once (`too_large`). The test passed only when the worker started more slowly than the 500 ms liveness check (reproduced: the test binary run directly failed 4/4; under `cargo test` it passed by start-up latency). Fix: `0<&0` in the test's shell line; assertion and 2 s limit unchanged. Worker code unchanged (its parent-death watcher works: stopped 2–420 ms after the app died). `cargo test -j 3 --test vision_worker`: PASS 4/4; direct runs 5/5 PASS |
| (b) Rails `LocalOcr` E2BIG on Linux | `f0ffe1f9` | Only the test passed a 150 KB JSON as one `ruby -e` argument (Linux MAX_ARG_STRLEN 128 KiB). The test now writes it to a temp file and passes its path. Production `LocalOcr.recognize` already passes only languages + image path (no change needed). `bin/rails test test/services/finance/local_ocr_test.rb` in a `git archive HEAD` export with `TEST_ENV_NUMBER=_a4` (local Postgres, database created and dropped): PASS 5/5. Linux itself NOT TESTED locally (macOS has no per-argument limit) |
| (c) Stage C2 | see Commits | below |

Stage C2 work completed in this session:
- Garbled detector: rule changed from "starts or ends with two digits" to "at least three digits", so `1'234.5é` is caught
  (the uncommitted test already expected it and failed). All false-positive cases still pass.
- ONNX registration: `deps.onnx` now accepts a v2 engine (Agent 3's `ppocrV6SmallEngineV2`) or a v1 engine, registered
  through `lazyEngine()` (module imported on first use; its own `available()` / `health()`; a module that fails to load
  is unavailable and Tesseract reads instead). `ocrEngine.ts` has `onnxEngineLoader(modules)`, which builds the engine
  from the module's `ppocrV6SmallEngineV2({ assetBase })`; the module map is **empty**, so nothing is registered yet.
- Vision languages: English alone keeps the request's Chinese, so today's default request (en, zh-Hans, zh-Hant) still
  reaches Vision as `en-US,zh-Hans,zh-Hant` (the narrowing would otherwise have sent `en-US` only and lost Chinese).
- Evidence (from `clients/universal`): `npx vitest run test/ocrOrchestrator test/desktopOcr.test.ts test/ocrDeferral.test.ts ../../packages/finance-core/test --maxWorkers=2`
  PASS 699 (3 opt-in real-engine tests skipped); `npm run -s typecheck` PASS (no errors); `vite build` with OCR unset
  PASS and emits no ONNX worker or ort-wasm file.

### ONNX switched on through the build gate (2026-12-03)

Agent 3 landed the gate (`38f9ac90`, engine `f50d1207`). `ocrEngine.ts` now takes `modules` from
`virtual:billie-ocr-onnx` (type declaration: `src/services/ocr/orchestrator/billieOcrOnnx.d.ts`); the plugin is in
vite.config's plugin list, so Vitest resolves it too and no vite.config change was needed. The ONNX engine is
registered only when the build ships every PP-OCR asset AND the runtime `onnx` family is on.
Evidence: `vite build` with OCR unset: no onnxEngine/worker chunk, no ort-wasm, no ocr/onnx (PASS);
with `VITE_BILLIE_OCR_ENABLED=1` and engines `apple-vision,onnx,tesseract`: `onnxEngine-*.js`, `worker-*.js`, and
ocr/onnx/{3 models, dictionary, ort-wasm .wasm/.mjs} in the manifest (PASS); OCR Vitest suites incl. test/ocrOnnx
173 passed, 3 skipped (PASS); typecheck clean (PASS). Real ONNX reads in the app: NOT TESTED.

### ONNX build gate (request to the lead / Agent 3, owner of `ocrAssets.ts`) (done, see above)

Importing the ONNX module from app code in any form (`import.meta.glob` behind `import.meta.env` included) made
`vite build` with OCR **off** emit an unreferenced `worker-*.js` and the 15 MB `ort-wasm-simd-threaded-*.wasm`
(measured), i.e. into Production. So the app does not import it (DECISIONS.md D-22). To turn it on, in one commit:
1. `ocrAssets()` plugin (ocrAssets.ts): `resolveId(id)` returns `"\0virtual:billie-ocr-onnx"` for
   `"virtual:billie-ocr-onnx"`; `load(id)` returns, when `ppocrAssetsWanted(process.env)`,
   `export const modules = { onnx: () => import(<absolute path of src/services/ocr/onnx/onnxEngine.ts>) };`, else
   `export const modules = {};`.
2. A declaration `declare module "virtual:billie-ocr-onnx" { export const modules: Record<string, () => Promise<unknown>>; }`.
3. In `ocrEngine.ts` replace `const ONNX_MODULES = {}` by the virtual module's `modules` (Agent 4 can do 2 and 3).
Then check `vite build` with OCR off has no `worker-*.js`/`ort-wasm*` and with `VITE_BILLIE_OCR_ENABLED=1
VITE_BILLIE_OCR_ENGINES=apple-vision,onnx,tesseract` has both plus `ocr/onnx/*` in the manifest.

## Stage C2 (2026-12-02): ONNX registration, routing by document type, second readings

- **Structured native code** (`4154ca42`): `OcrPageError.native`; `visionEngine.ts` no longer parses messages.
- **ONNX engine**: `registerPlatformEngines` registers `ppocr-v6-small` (family `onnx`) on macOS, Windows, Linux and Web
  when `deps.onnx` is given and the `onnx` family is on. (Superseded 2026-12-03: see "ONNX build gate" above.) **The real adapter is NOT wired**: `services/ocr/onnx/` is
  Agent 3's untracked work in progress with no engine export yet. To wire it, add one line in `ocrEngine.ts`
  (`onnx: async () => (await import("./ocr/onnx/<module>")).<factory>()`), returning a v1 `OcrEngine`. Until then
  nothing changes at run time even with `VITE_BILLIE_OCR_ENGINES` including `onnx`.
- **Routing**: statements / scanned PDFs / generic: ONNX, Vision, Tesseract. Receipts / account screenshots: Vision, ONNX,
  Tesseract. Tesseract is last resort and never selected for ja/ko; ONNX never for ko. `ENGINE_PRIORITY` in
  `platformEngines.ts`.
- **Garbled numbers**: `isGarbledNumericToken` / `garbledNumericTokens` / `hasGarbledNumericToken` in
  `packages/finance-core/src/ocr/garbled.ts` (exported from `@billie/finance-core`). Vision pages with such a token are
  re-read by the next engine; kept with warning `unverified_reading` when nobody else can read them. For Agent 5: use
  the same detector to refuse a garbled amount, and treat `unverified_reading` as "review required".
- **Vision languages**: one script only (`visionRequestLanguages`); callers still send en + zh-Hans + zh-Hant, so today
  Vision receives `en-US,zh-Hans,zh-Hant` reordered by the first language. Passing the user's locale first is a caller
  change (`readLocalDocument.ts`, finance-core `pipeline.ts`), not done.
- `prepareOcr()` now prepares Vision whenever it is registered, not only when it is the first engine.
- NOT TESTED: the real ONNX adapter; the installed app.

## Stage C integration (2026-12-02)

- `VISION_EMBEDS_TESSERACT_FALLBACK = false`: macOS registers `apple-vision` (priority 0, `orchestrator/visionEngine.ts`,
  built on `appleVisionDesktopEngine()` without a fallback) and `tesseract-js` (priority 10). The orchestrator owns fallback.
- Native code mapping: `ocr_preparing` / `ocr_busy` / `engine_unavailable` → hold, never a breaker fault; `ocr_timeout`,
  the adapter's own 20 s deadline and `ocr_crashed` → one breaker fault each request (`OcrEngineOutput.health = "fault"`);
  other page errors are neither. Detail: OCR_ARCHITECTURE.md §5.
- `visionStatus()` drives Vision's `available()` / `health()`: `preparing`, `failed` or `compilerBusy` → passed over
  without a request; `idle` → `ocr_prepare` is started and the request is tried; a failing status call → tried.
- A `fallback` event (and the `fallback_used` warning) is now also emitted when a preferred engine is passed over
  (held, unhealthy, breaker open) without being tried.
- Tests (`test/ocrOrchestrator/visionStageC.test.ts`, real adapter, Tauri commands stood in): not ready → whole document
  by Tesseract with exactly one `fallback`; crash on page 2 → only page 2 re-read; holds are not faults; repeated
  `ocr_timeout` opens the breaker. OCR off: `ocrDeferral.test.ts` and the "entirely off" test, unchanged and passing.
- Evidence: `test/ocrOrchestrator` 75 passed, 3 skipped (opt-in real engines); OCR suites + finance-core
  (44 files) 792 passed, 7 skipped; `tsc --noEmit` clean. NOT TESTED: the installed app (`ocr_status` from a running
  WebView is untested by Agent 1 too) and real Vision through the orchestrator (Agent 6, Stage D,
  `BILLIE_OCR_REAL_ORCHESTRATOR=1`).
- (Resolved in `4154ca42`: the native code is a structured `native` field; the message is no longer parsed.)

## Follow-ups of 2026-12-02 (lead decisions)

Decisions recorded: 50 MP is the shared pixel limit; `readLocalDocument.ts` call sites for `checkOcrImage` /
`checkOcrPageCount` are Agent 5's; `VISION_EMBEDS_TESSERACT_FALLBACK` flips in Stage C when the lead says so; statistics
are kept across sign-out; `realEngines.real.test.ts` stays opt-in (Agent 6 runs it in Stage D).

- **Per-workflow gating (done, `77767d8`).** Receipts: `ocrEngine("receipt")` in `receipt.ts`; Receipt page and the
  AddSync "scan" card and Import's receipt link gate on `ocrWorkflowEnabled("receipt")`. Statements:
  `ocrEngine("scanned_pdf")`, `UNIVERSAL_ACCEPT`, `statementExtensions`, `importScannedPdf` and Import's recognition
  status gate on `ocrWorkflowEnabled("scanned_pdf")`. With defaults (all workflows) and with OCR off nothing changes.
  **Account screenshots have no client call site to switch**: `src/components/AccountCapture.tsx` no longer exists and
  `AccountBackend.recognize` has no local implementation; `src/accounts/*` is claimed by `claude-e7c99098` and
  `claude-6c7adf76-ui`. Whoever implements it should use `ocrEngine("account_screenshot") ?? await initOcrEngine("account_screenshot")`
  and offer the upload only when `ocrWorkflowEnabled("account_screenshot")`.
- **Statistics on "delete all local data": not done.** The client has no such hook (only per-key `localStorage` removals in
  signOut/session/theme/ai router). When one exists it should call `ocrStatistics()?.clear()`.
- **Build proof (PASS).** `VITE_BILLIE_OCR_ENABLED=1 npx vite build --outDir <scratch>`: `ocr/manifest.json` version
  `e5f48bbe9139603c`, 7 files, 7/7 SHA-256 match the emitted assets, no emitted `ocr/` file missing from the manifest.
- **Service worker in headless Chromium 159 (PASS)**, built output served from 127.0.0.1: first load 200 with matching
  hashes; caches `billie-ocr-assets-meta` + `billie-ocr-assets-e5f48bbe9139603c` hold exactly the two fetched assets; a
  tampered `chi_tra.traineddata.gz` is answered 502 with 0 bytes and not cached; with the context offline and the server
  closed, cached assets still load with matching hashes (0 server hits) and an uncached asset fails. Not covered: a
  service-worker restart while offline (unit-tested in the sandbox only), WebKit/Firefox.

## Defect status (QA, docs/qa/ocr/DEFECTS.md)

| Defect | What I did | Remaining (owner) |
| --- | --- | --- |
| D-01 | `OCR_DOCUMENT_POLICY` (25 MB, **50 MP**, 16 384 px side, pages receipt 5 / screenshot 5 / statement 50) + header parser for PNG/JPEG/WebP/GIF; orchestrator never hands an oversized image to an engine (page `too_large`) | A1: call `checkOcrImage` in the Tesseract path and decode HEIC/TIFF only under `maxImagePixels`; confirm 50 MP. Owner of `readLocalDocument.ts`: call `checkOcrImage` before passing an image on |
| D-10 | `checkOcrPageCount(pages, "receipt")` and orchestrator `too_large` for > 5 receipt pages | Owner of `readLocalDocument.ts` (A5?): check `pages.length` with `checkOcrPageCount` before reading text or rendering (today `pageLimit` is checked after `readPdfPages`) |
| D-17 / D-16 | Vision is held (60 s doubling to 10 min) when not answering; standby Tesseract reads at once; breaker untouched; `health()` checked before each attempt | A1: a cheap `ocr_vision_status` (ready / preparing / failed) so Vision's adapter can report `health() = unavailable` and no request ever waits for the deadline; in no-fallback mode map not-answering errors to page code `engine_unavailable` instead of `recognition_failed` |
| D-07 | All requests queue (concurrency 1); an adapter's silent switch to another engine is detected, announced with `fallback` + `engine` events, and holds Vision | none in my files |
| D-05 | Mobile engines get `ENGINE_DEADLINES.mobile`, immediate cancel acknowledgement, forced shutdown after grace, breaker fault | Plugin owner (unassigned): stop native work on cancel; Android `Tasks.await` with a timeout |
| D-04 / D-13 | `ocr/manifest.json` (SHA-256 SRI per asset, content-derived version) from `ocrAssets.ts`; `ocr-sw.js` caches per version, verifies every asset, deletes old versions | Verified in headless Chromium 159; WebKit/Firefox not run |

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
