# OCR architecture decisions

Short ADR-style records for the OCR engine contract, orchestrator and capability controls. Context:
[OCR_ARCHITECTURE.md](OCR_ARCHITECTURE.md). Status values: Accepted, Provisional (revisit when benchmarks land).

## D-1 Extend the v1 contract; do not replace it (Accepted, 2026-12-01)

The financial pipeline, receipt reader and tests all consume `OcrEngine`/`OcrResult`. Contract v2 adds a
separate `OcrEngineV2` interface and a `UnifiedOcrResult` that is a strict superset of `OcrResult`; v1 types gain
only optional fields. Existing engines run through `adaptLegacyEngine`. Trade-off: two engine interfaces exist for
a while; in exchange no consumer and no working engine had to change.

## D-2 Contract types live in finance-core, re-exported through `./universal` (Accepted)

`packages/finance-core/src/ocr/contract.ts` is pure (no I/O, no timers) and is re-exported from
`universal/ocr.ts`, so the lead-owned `src/index.ts` does not change. The orchestrator, which needs timers, Tauri
and storage, lives in the client (`clients/universal/src/services/ocr/orchestrator/`).

## D-3 Page-level problems are data, engine-level problems are exceptions (Accepted)

An engine reports unreadable pages in `errors` and returns what it could read; it throws `OcrEngineError` only
when it failed as a whole. This is what makes per-page fallback and partial results possible. Error messages are
codes, never engine output, so errors can be logged.

## D-4 Cancellation is acknowledged immediately; cleanup continues in the background (Accepted)

The caller's promise rejects with an `AbortError` as soon as its signal aborts. The orchestrator then aborts the
engine, calls `cancel()`, waits a 2 s grace and shuts the engine down if it has not stopped. The queue slot is
released only when the engine has stopped or been shut down, so a slow engine is never driven twice.

## D-5 Separate initialisation and recognition deadlines, set per registration (Accepted)

Model loading and recognition have very different costs (Tesseract: 60 s load, 90 s per page). Deadlines are
`init` and `base + perPage × pages`, configured where the engine is registered. The legacy Vision registration
uses generous limits that cover its embedded Tesseract fallback so the orchestrator never cuts that chain short.

## D-6 Fallback reads only the pages still missing (Accepted)

The next engine reads the pages that are still missing. If the first engine timed out or read nothing, that is the
whole document; otherwise only the failed pages, and pages already read are kept. This matches the Vision adapter's
existing policy. Pages from different engines can coexist in one result; each page records its engine, and
Tesseract's script variants are kept only when one engine read everything.

## D-7 The circuit breaker counts engine faults, not unreadable documents (Accepted)

Thrown errors, timeouts, crashes and `cancel_timeout` are faults. A result with page errors means the engine is
responsive and resets the count; a bad photo must not lock out the only engine on a platform. Caller cancellation
is neutral. 3 consecutive faults open the breaker for 30 s, doubling per failed half-open probe to 5 min.

## D-8 One recognition at a time by default (Accepted, Provisional on mobile)

Global concurrency is 1 with 8 waiting jobs. OCR engines hold hundreds of MB; the app reads one document at a time
from the user's point of view. Engines can declare `maxConcurrency`, which the orchestrator also enforces.

## D-9 Statistics are collected but do not drive selection yet (Provisional)

Selection is static: language coverage, then registration priority. Statistics (per engine × document type ×
language bucket) are persisted locally so a later policy can prefer the engine that is faster or more accurate on
this device. Changing the order on statistics needs benchmark evidence (Agents 2/3) and a new decision here.

## D-10 Statistics hold counts and milliseconds only (Accepted)

No text, file names, amounts, images or error messages; keys are validated against enumerations and patterns.
Bounded to 48 buckets and 32 KB. Stored in the WebView's `localStorage`, never sent anywhere.

## D-11 Capability controls are three build-time variables (Accepted)

`VITE_BILLIE_OCR_ENABLED` keeps its meaning: anything but `"1"` turns everything off, so Production stays off.
`VITE_BILLIE_OCR_WORKFLOWS` and `VITE_BILLIE_OCR_ENGINES` narrow what is on. Defaults with the overall switch on
reproduce today's behaviour (all workflows, every existing engine family); ONNX is off by default. Run-time
(user-facing) switches are out of scope.

## D-12 Confidences are never compared across engines (Accepted)

Engines report confidence on their own scales (Vision, Tesseract, ML Kit and PP-OCR differ). The unified result says
so (`confidence.calibrated = false`). Selection and fallback never use confidence; review thresholds are a
per-engine policy owned by the financial layers.

## D-13 Vision with embedded fallback stays one engine until Agent 1 finishes (Superseded by D-18)

`VISION_EMBEDS_TESSERACT_FALLBACK = true` in `platformEngines.ts` registers the existing Vision adapter, which embeds
its own Tesseract fallback, as one engine. Switching to `false` registers Vision without fallback plus Tesseract as
a separate engine. Only registration code changes.

## D-14 One size policy, checked before decoding (Accepted, 2026-12-02)

`OCR_DOCUMENT_POLICY` in finance-core is the single source for bytes, decoded pixels (50 MP, to be confirmed with
Agent 1) and pages per document type. Dimensions come from image headers, so a decompression bomb is refused in
microseconds instead of after an engine decoded it (QA D-01). The orchestrator enforces it for every engine; the
input and rendering layers must call it before rendering (QA D-10).

## D-15 "Not answering" is a hold, not a fault (Accepted, 2026-12-02)

An engine that is preparing models, busy or reports itself unavailable is passed over for a hold that doubles while
it persists (60 s to 10 min), and a standby engine reads at once. The circuit breaker is reserved for faults, so a
35-minute model compile cannot flap it (QA D-17). A silent engine switch inside an adapter is detected and announced
with a `fallback` event (QA D-07). Trade-off: one request per hold period still waits for Vision's own deadline until
the native side offers a cheap preparation-status probe for `health()` (requested from Agent 1).

## D-16 Progress events carry ids and numbers only (Accepted, 2026-12-02)

`onEvent` lets the UI say which engine read a document and when it fell back, without exposing text. The orchestrator
builds every event itself; engine-supplied events are reduced to validated page numbers.

## D-17 Browser OCR assets are content-addressed and verified (Accepted, 2026-12-02)

The service worker's cache is named by a manifest version derived from asset hashes, and every asset is verified
against its SHA-256 before it is cached or served (QA D-04, D-13). Network-first manifest, so a new build is picked up
on the next load; offline keeps the last verified set.

## D-18 The orchestrator owns fallback on the Mac (Accepted, 2026-12-02, Stage C)

`VISION_EMBEDS_TESSERACT_FALLBACK = false`: Vision is registered without its embedded fallback and Tesseract as a
separate engine. Vision's `health()` reads the native `ocr_status`, so no request waits behind model preparation or a
busy system compiler. Not-ready answers hold Vision and are never breaker faults; only a hang (`ocr_timeout`, the
adapter's 20 s deadline) or a crash is, reported through `OcrEngineOutput.health = "fault"` because the adapter returns
them inside a result. Trade-off: the fault/unreadable distinction reads the native code from the adapter's page message,
which a test pins against the real adapter. A fallback event is also emitted when a preferred engine is passed over
without being tried. A PDF over the page limit is `unsupported` (Agent 5, 1e7f0a9).

## D-19 Engine order by document type; ONNX registered; Tesseract last resort (Accepted, 2026-12-02, Stage C2)

From the benchmark (tools/ocr-bench/RESULTS.md, docs/progress/OCR_PROGRAM.md): statements, scanned PDFs and generic
reads go ONNX (`ppocr-v6-small`), then Apple Vision, then Tesseract; receipts and account screenshots go Vision
(speed), then ONNX, then Tesseract; without Vision, ONNX then Tesseract. Implemented as a per-document-type priority on
the registration (`priorityFor`). Tesseract is `lastResort` (after every other engine whatever the language coverage)
and is never selected when the request includes Japanese or Korean; ONNX is never selected for Korean (no Hangul). The
ONNX engine is registered on macOS, Windows, Linux and the Web only when the build provides the adapter and the `onnx`
family is on. It is registered lazily (`lazyEngine` in platformEngines.ts): its module is imported on first use, a v2
adapter's own `available()` / `health()` are used, and a module that fails to load is simply unavailable.

## D-20 A page with a garbled number is read again (Accepted, 2026-12-02, Stage C2)

`isGarbledNumericToken` (finance-core `ocr/garbled.ts`, pure, reusable by the financial layer) recognises a number
whose digits were replaced by letters (`36,237.9łł`, `52.175,3ą`). The Vision engine lists such pages in
`OcrEngineOutput.reread`; the orchestrator, which still never inspects text itself, sends them to the next engine,
whose reading wins. It is not a fault and not a hold, and a `fallback` event is emitted. If no other engine can read
the page, Vision's reading is kept and the result carries the `unverified_reading` warning: a marked reading is better
than a missing page, and the financial layer can refuse the amount with the same detector. The detector prefers
missing a garble to re-reading clean pages: units, identifiers, month-name dates and CJK counters are not flagged.
Amount validation as a second trigger is the financial layer's (not done here).

## D-21 Vision gets one script's languages (Accepted, 2026-12-02, Stage C2)

`visionRequestLanguages` narrows the request to the script of its first language: Chinese with English only, Japanese
with English only, Korean alone, Latin-script languages together; English alone keeps the request's Chinese, so today's
default request (en, zh-Hans, zh-Hant) reaches Vision unchanged. Vision is never given all eight languages, which
breaks Chinese. Callers still pass en + zh-Hans + zh-Hant today; choosing the first language from the user's locale or
the document is the callers' job (readLocalDocument.ts, pipeline.ts).

## D-22 The ONNX module is provided by the build, not imported by the app (Accepted, 2026-12-03)

Any import of `services/ocr/onnx/onnxEngine.ts` from app code, even an `import.meta.glob` behind a false build-time
condition, makes Vite build its Worker and copy onnxruntime-web's 15 MB WebAssembly into every build (verified with
`vite build`: an unreferenced `worker-*.js` and `ort-wasm-*.wasm` in a build with OCR off). Production builds must not
carry them. So `ocrEngine.ts` takes the module from a map that is empty today (`onnxEngineLoader`, engine not
registered), and the `ocrAssets()` Vite plugin is to provide it only when `ppocrAssetsWanted()` (handoff note, "ONNX
build gate"). Rejected: a glob guarded by `import.meta.env` (still emits the assets); a plain dynamic import (same).

## D-23 Android ML Kit is opt-in: its own `mlkit` family (Accepted, 2026-12-05, Stage F)

Google ML Kit sends usage metrics to Google and documents no opt-out (terms and android-data-disclosure; the only
network backend in the AARs is the `cct` transport, removed by our manifest, but the telemetry statement stands and
could not be verified on a device). The product promise is "recognition never leaves the device", so ML Kit is not
treated as an ordinary mobile engine. `OcrEngineFamily` has a separate `"mlkit"` value (contract.ts); engine id
`mlkit-text-v2` maps to it; it is not part of the `all` list of `VITE_BILLIE_OCR_ENGINES` and runs only when a build
names `mlkit`. `registerPlatformEngines` registers nothing on Android otherwise (iOS keeps family `mobile`, Apple
Vision). Consequence: an Android build without `mlkit` named has no OCR engine, and the Android privacy
configuration is pinned by `test/ocrPlatforms/androidPrivacyConfig.test.ts`. Rejected: ML Kit in `mobile` and on by
default (silent telemetry); shipping Tesseract/ONNX on Android instead (separate work, not decided). Open: device
network capture (BLOCKED, no Android SDK/device); QA DEFECTS D-06.
