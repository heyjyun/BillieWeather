# OCR architecture (contract v2, orchestrator, capability controls)

Status: contract v2 and the orchestrator are implemented in TypeScript; see the "Implementation status" table at
the end for what is wired into the app. Platform engine choices in the capability table are **provisional** until
the OCR benchmarks (docs/research/ocr, tools/ocr-bench) land. Decisions are recorded in [DECISIONS.md](DECISIONS.md).

OCR in BillieWeather runs on the device. No document image, recognised text or statistic leaves the
device through this subsystem, and cloud engines cannot be registered.

## 1. Layers

```
Document Input        file picker, drag and drop, camera; size/type checks         services/documentInput.ts, ocr/readLocalDocument.ts
      |
Preprocessing         PDF text layer first; scanned pages rendered to images,        ocr/pdfRaster.ts, imageSize.ts
      |               EXIF/quarter-turn rotation, size limits
      v
Orchestrator          selection, queue, deadlines, fallback, circuit breaker,        services/ocr/orchestrator/
      |               cancellation, health, local statistics
      v
Engine Registry and   which engines exist on this platform and are allowed by        orchestrator/platformEngines.ts,
Capability Detection  the capability controls                                         orchestrator/platform.ts, ocrFeature.ts
      |
      v
Platform Engine       Apple Vision (Rust child process), Tesseract WASM,             ocr/nativeEngines.ts, ocr/tesseractEngine.ts,
Adapters              ML Kit / Vision mobile plugin, future ONNX PP-OCR               src-tauri/src/ocr/*
      |
      v
Unified OCR Result    UnifiedOcrResult (superset of the v1 OcrResult)                packages/finance-core/src/ocr/contract.ts
      |
======|=============== nothing below this line knows which engine ran ==================================
      v
Financial extraction, review, persistence (other layers)                            finance-core universal/pipeline.ts, receipt/*,
                                                                                    pages Receipt/Import/AddSync
```

Rules that keep the layers apart:

- Financial extraction consumes `OcrResult` (v1) or `UnifiedOcrResult` only. It never imports an engine, never
  branches on an engine id for parsing, and never compares confidences across engines.
- Engine adapters return geometry, text and engine-reported confidence. They do not parse dates, amounts or
  currencies and do not decide what to save.
- The orchestrator never inspects text. It looks at page numbers, error codes, timings and descriptors only.

## 2. Contracts

All types live in `packages/finance-core/src/ocr/contract.ts` and are re-exported from
`packages/finance-core/src/universal/ocr.ts`, so `import { ... } from "@billie/finance-core"` reaches them through
the existing `./universal` barrel. `OCR_CONTRACT_VERSION = 2`.

### 2.1 v1 (unchanged, still the consumer contract)

`OcrEngine { info: { id, location, languages }, recognize({ images, languages, signal }) => OcrResult }`
and `OcrResult { engine, languages, pages, errors, unsupported, scriptVariants? }`. v2 adds only **optional**
fields to v1 types, which `parseOcrResult` keeps when well formed and drops otherwise:

| Type | Optional v2 field | Meaning |
| --- | --- | --- |
| `OcrLine` | `polygon?: OcrPoint[]` | outline (3+ points) for rotated or curved text; the box stays the axis-aligned bound |
| `OcrLine` | `language?: string` | language detected for the line (BCP 47) |
| `OcrLine` | `block?: number` | the engine's own block/paragraph index |
| `OcrPage` | `language?: string` | the page's dominant detected language |

### 2.2 Engine contract v2: `OcrEngineV2`

```ts
interface OcrEngineV2 {
  readonly descriptor: OcrEngineDescriptor;   // identity and capabilities
  available(): Promise<boolean>;              // cheap probe, never loads models
  initialize(signal?): Promise<void>;          // loads models / starts workers; idempotent
  recognize(request: OcrRecognizeRequest): Promise<OcrEngineOutput>;
  cancel?(): Promise<void>;                    // stop running work; the request signal is aborted too
  shutdown(): Promise<void>;                   // release everything; initialize() may run again
  health(): Promise<OcrEngineHealth>;          // uninitialized | ready | degraded | unavailable (+ reason code)
}

interface OcrEngineDescriptor {
  id: string;                 // /^[a-z0-9][a-z0-9._-]{0,39}$/, e.g. "apple-vision", "tesseract-js", "onnx-ppocr-v5"
  version: string;            // engine + model version, "unknown" until known
  family: "apple-vision" | "onnx" | "tesseract" | "browser" | "mobile" | "custom";
  location: "device" | "cloud";       // "cloud" is refused at registration
  platforms: OcrPlatform[];           // macos | windows | linux | web | ios | android
  languages: string[];                // "en", "zh-Hans", "zh-Hant", ...
  documentTypes: OcrDocumentType[];   // receipt | account_screenshot | statement | generic
  maxConcurrency?: number;            // default 1
  readingOrder?: "engine" | "geometric";
}

interface OcrRecognizeRequest { images: OcrImage[]; languages: string[]; documentType: OcrDocumentType; signal?: AbortSignal }
type OcrEngineOutput = OcrResult & { warnings?: string[] };
```

`adaptLegacyEngine(engineOrLoader, descriptor)` turns any v1 `OcrEngine` (or a lazy loader of one) into an
`OcrEngineV2`; `describeLegacyEngine(info, overrides)` builds a permissive descriptor for it. This is how the
existing Vision, Tesseract and mobile adapters run under the orchestrator without being rewritten.

### 2.3 Structured errors: `OcrEngineError`

`OcrEngineError { code, retryable, engine: string | null, phase: "init" | "recognize" | "cancel", retryAfterMs?, attempts }`.
The message is always `ocr_<code>`; it never carries engine output, paths or file names, so it is safe to log.
`name` is `"OcrEngineError"`, except `cancelled`, which is an `"AbortError"` (the platform convention that
existing consumers already test for). `toOcrEngineError(anything, engine, phase)` normalises whatever an
engine throws.

| Code | Phase | Retryable | Meaning |
| --- | --- | --- | --- |
| `disabled` | init | no | switched off by the capability controls |
| `no_engine` | init | no | nothing registered matches platform, document type and languages |
| `unavailable` | init | no | the engine's probe says it cannot run here |
| `init_failed` | init | no | initialisation threw |
| `init_timeout` | init | yes | initialisation exceeded its deadline |
| `recognize_failed` | recognize | yes | recognition threw |
| `recognize_timeout` | recognize | yes | recognition exceeded its deadline |
| `crashed` | recognize | yes | the worker or child process died |
| `cancelled` | cancel | no | the caller cancelled |
| `cancel_timeout` | cancel | yes | the engine did not stop within the grace period and was shut down |
| `queue_full` | recognize | yes | the bounded queue is full |
| `circuit_open` | init | yes | every eligible engine is cooling down (`retryAfterMs` says how long) |
| `invalid_input` | recognize | no | the request is malformed (no images, bad page numbers) |
| `too_large` | recognize | no | the document breaks the size policy (2.5): too many pages for its type |
| `invalid_result` | recognize | no | the engine returned something that is not an OCR result |
| `shutdown` | init | no | the orchestrator is shutting down |

Page-level problems are **not** exceptions: they stay in `OcrResult.errors` (`OcrErrorCode`: `decode_failed`,
`recognition_failed`, `too_large`, `cancelled`, `unsupported_format`, `engine_unavailable`). Of these,
`recognition_failed`, `engine_unavailable` and `unsupported_format` are engine-specific and trigger page fallback
(`OCR_FALLBACK_PAGE_CODES`); the others describe the input and are reported as they are.

### 2.4 Unified result: `UnifiedOcrResult`

A superset of `OcrResult`, so every v1 consumer (`parseOcrResult`, `createOcrDraft`, `readLocalDocument`)
accepts it unchanged.

| Field | Meaning |
| --- | --- |
| `contract: 2` | |
| `engine` | engine that read the first page that was read (v1 meaning) |
| `pages: OcrPageV2[]` | each page adds `engine` (who read it), `blocks`, `text`, and every line adds `order` (reading order) and `block`. The `lines` array keeps the engine's own order and every v1 field |
| `text` | all pages in reading order, pages separated by `\f` |
| `detectedLanguages` | languages the engines reported; empty means unknown |
| `attempts` | every engine considered, in order: outcome (`success`, `partial`, `failed`, `timeout`, `cancelled`, `input_rejected`, `skipped`), code, phase, pages requested/read, init and recognise milliseconds |
| `durationMs`, `queuedMs` | wall time in the orchestrator, and the part spent waiting in the queue |
| `warnings` | codes only: `fallback_used`, `language_unsupported:<lang>`, `script_variants_dropped`, engine warning codes |
| `partial`, `missingPages` | pages that no engine could read; each is explained in `errors` |
| `confidence` | `{ calibrated: false, note }`: **confidences are engine-specific and uncalibrated. Compare them only within one engine and version, never across engines.** A threshold such as the receipt review's 0.8 is a per-engine policy, and pages read by different engines after a fallback carry different scales |
| `scriptVariants` | kept only when one engine read the whole document (Tesseract's zh-Hans/zh-Hant readings); otherwise dropped with `script_variants_dropped` |

Reading order is geometric by default: lines whose vertical centres lie within half a line height form a row,
rows top to bottom, then left to right (the same rule as `receiptLinesFromPages`). Engines that already emit
lines in reading order declare `readingOrder: "engine"`. Blocks follow the engine's `block` index when given,
else a vertical gap larger than the page's median line height.

### 2.5 Document-size policy (QA D-01, D-10)

`packages/finance-core/src/ocr/policy.ts`: one `OCR_DOCUMENT_POLICY` for every path, checked **before anything is
decoded or rendered**: `maxBytes` 25 MB, `maxImagePixels` 50 MP (admits a 48 MP phone photo; a 300 dpi page is
24 MP in pdfRaster), `maxImageSide` 16 384 px, `maxPages` receipt 5 / account screenshot 5 / statement 50 / generic 50.
`ocrImageDimensions(bytes)` reads PNG, JPEG, WebP and GIF headers without decoding; `checkOcrImage` and
`checkOcrPageCount` return a violation code or null. HEIC and TIFF headers are not parsed: an engine that decodes
them applies `maxImagePixels` itself.

Where it is enforced: the orchestrator (implemented: an oversized image becomes that page's `too_large` error and
never reaches an engine; too many pages rejects the request with `too_large`); `readLocalDocument` and the PDF
rasteriser (requested from their owners: check bytes and page count before rendering, pixels before decoding);
engines (Agent 1: header check in the Tesseract path).

### 2.6 Progress events

`recognize({ ..., onEvent })` (optional on both the v1 and v2 request) receives `OcrEvent`s: `{ type: "engine", id,
version? }` when an engine starts (id matches `OCR_ENGINE_ID`; for technical details only), `{ type: "fallback" }`
once per engine switch, and `{ type: "page", page, total }` when an engine reports page progress. Events are built
by the orchestrator from ids and numbers; nothing an engine returns as text is forwarded. A throwing callback is
ignored, and nothing is emitted after the caller cancelled. Engines that ignore `onEvent` keep working.

## 3. Orchestrator

`OcrOrchestrator` (`clients/universal/src/services/ocr/orchestrator/orchestrator.ts`). All time comes from an
injected `Clock` (`now`, `setTimeout`, `clearTimeout`), so every test is deterministic.

### 3.1 Request flow

1. **Admission.** `disabled` if the document type's workflow is switched off. The job enters a bounded queue
   (default: 1 running, 8 waiting). A full queue rejects at once with `queue_full`. A job cancelled while
   waiting leaves the queue at once.
2. **Selection** (3.3) produces an ordered candidate list. None: `no_engine`.
3. **Per candidate:** skip a standby engine whose primary already answered; skip an engine that is held as not
   answering or whose `health()` says `unavailable` (attempt `skipped`, `unavailable`; 3.6); skip if its breaker is
   open (attempt `skipped`, `circuit_open`); otherwise initialise
   under the **initialisation deadline**, then recognise the still-missing pages under the **recognition
   deadline** (`base + perPage × pages`, per registration).
4. **Fallback.** Pages the engine returned are kept. Pages it did not return, or returned with an
   engine-specific error code, go to the next candidate. When the first engine read nothing (or timed out),
   that is the whole document; when it read some pages, only the failed ones. The first engine that reads a
   page keeps it.
5. **Result.** If at least one engine returned a result, a `UnifiedOcrResult` (possibly `partial`). If every
   attempt threw, the last error is thrown with all `attempts` attached.

### 3.2 Engine state machines

Lifecycle per engine:

```
          initialize()             ok
 idle ─────────────────▶ initializing ─────▶ ready ──── recognize() ... ────┐
  ▲                           │                 │                           │
  │      init error/timeout   │                 │ cancel_timeout / crash    │
  └───────────────────────────┴─────────────────┴── shutdown() (best effort)┘
```

An initialisation in progress is shared by concurrent requests. A timeout aborts the init signal, calls
`shutdown()` without waiting for it longer than the cancel grace, and returns the engine to `idle`, so the next
request starts clean.

Circuit breaker per engine (engine faults only: thrown errors, timeouts, crashes, `cancel_timeout`; a returned
result with page errors is a responsive engine and counts as success; caller cancellation counts as neither):

```
 closed ── N consecutive faults (default 3) ──▶ open ── cooldown elapsed ──▶ half_open
   ▲                                             ▲                              │
   │                                             └── probe fails (cooldown ×2, ─┤
   │                                                  capped at 5 min)          │
   └──────────────────────── probe succeeds ────────────────────────────────────┘
```

In `half_open` exactly one request probes the engine; concurrent requests skip it.

Cancellation: when the caller's signal aborts, the caller's promise rejects **immediately** with an
`AbortError` (`OcrEngineError("cancelled")`), whatever the engine is doing. Internally the orchestrator aborts the
engine's signal, calls `cancel()`, and waits up to the **cancel grace** (default 2 s) for the engine to settle. An
engine that does not settle is `shutdown()` and recorded as `cancel_timeout` (a breaker fault). The queue slot is
released only after that, so a stuck engine is never driven twice at once. A recognition deadline follows the
same path with `recognize_timeout`.

### 3.3 Selection policy

Eligible engines, in this order of filters:

1. registered (device location only; ids must match the id pattern; duplicates refused),
2. allowed by the capability controls (overall switch, the engine's family switch; `custom` follows the overall switch),
3. `descriptor.platforms` contains the detected platform,
4. document type: a `generic` request accepts every engine; otherwise the engine must list the type or `generic`,
5. `available()` is true (probed once, bounded by the engine's init deadline, cached for the orchestrator's lifetime),
6. shares at least one language with the request.

Order: last-resort engines (Tesseract) after all others; then engines covering **all** requested languages before engines covering some (which add a
`language_unsupported:<lang>` warning when used); then the registration's priority **for the request's document type** (`priorityFor`, else `priority`;
lower first); then registration order. An engine registered with `notForLanguages` is never selected for a request
that includes one of them. Stage C2 order: statements, scanned PDFs, generic: ONNX, Vision, Tesseract; receipts and
account screenshots: Vision, ONNX, Tesseract. Statistics are collected (3.4) but **do not** reorder engines yet: that needs benchmark data and a
recorded decision (DECISIONS.md D-9).

### 3.4 Local performance statistics

`OcrStats` keeps one bucket per *engine id × document type × language bucket* (the sorted requested languages):
`count`, `successes`, `partials`, `failures`, `timeouts`, `cancellations`, `pages`, a fixed latency histogram
(edges 100 ms … 120 s) from which p50/p90/p99 are estimated, `maxMs`, init time totals, and an optional
correction signal (`fields`, `corrected`) that the review layer may report. Bounded: at most 48 buckets (least
recently updated evicted) and 32 KB serialised. Persisted through an injected storage (the app uses
`localStorage` key `billie.ocr.stats.v1`; tests use memory).

Statistics never contain document text, file names, amounts, images, or free-form error text. Keys are
validated (engine id pattern, enumerated document types, language tags); anything else becomes `other`. Values
are counts and milliseconds only.

### 3.5 Defaults

| Setting | Default | Notes |
| --- | --- | --- |
| concurrency | 1 | one recognition at a time on the device (memory) |
| queue | 8 waiting | |
| cancel grace | 2 s | caller acknowledgement is immediate regardless |
| breaker | 3 faults, 30 s cooldown, doubling to 5 min | |
| Apple Vision (legacy, embeds Tesseract fallback) | init 30 s; recognise 120 s + 120 s/page | covers Vision 20 s/page plus Tesseract 60 s load + 90 s/page inside the adapter |
| Tesseract | init 60 s; recognise 60 s + 100 s/page | the adapter has its own 60 s load / 90 s page limits |
| mobile plugin | init 30 s; recognise 60 s + 60 s/page | |
| other / tests | init 30 s; recognise 60 s + 60 s/page | |

### 3.6 Engines that are not answering (QA D-16, D-17, D-07)

Apple Vision can sit behind a Neural Engine model compile for many minutes. That is not a fault, and the breaker
must not open and close around it. The orchestrator recognises "not answering" from:

- an `OcrEngineError("unavailable")` from `initialize`/`recognize`,
- a result with `engine_unavailable` pages, or marked `health: "unavailable"` by the engine,
- a result in which **another** engine (valid id) read the whole document: the legacy Vision adapter's embedded
  Tesseract fallback after `ocr_preparing`/`ocr_busy`/`ocr_timeout`. The orchestrator then emits `fallback` and
  `engine` events, so the downgrade is no longer silent,
- `health()` reporting `unavailable` (checked before every attempt, bounded to 250 ms).

The engine is then **held**: passed over at once, without waiting for its deadline, for `unavailableHoldMs`
(default 60 s, doubling while it persists, at most 10 min, reset by a normal answer). The breaker is untouched. While
Vision is held, the **standby** Tesseract entry (`standbyFor: "apple-vision"`) reads; while Vision answers, the standby
is never used as a page fallback, because the adapter already embeds one. Concurrent requests queue (concurrency 1)
instead of hitting Vision's busy refusal.

Mobile plugin engines (QA D-05) run under the same deadlines (`ENGINE_DEADLINES.mobile`) and cancellation: the caller
is answered at once, a plugin call that never returns is shut down after the grace period and counted as a fault.
Stopping the native work itself is the plugin's job (open, unassigned).

## 4. Capability controls (flag model)

`clients/universal/src/services/ocrFeature.ts` resolves build-time env into one immutable object:

| Env (Vite, build time) | Values | Default |
| --- | --- | --- |
| `VITE_BILLIE_OCR_ENABLED` | `"1"` turns OCR on; **any other value or unset turns everything off** | unset (off) |
| `VITE_BILLIE_OCR_WORKFLOWS` | comma list of `receipt`, `account_screenshot`, `scanned_pdf`, or `all` / `none` | `all` |
| `VITE_BILLIE_OCR_ENGINES` | comma list of `apple-vision`, `onnx`, `tesseract`, `browser`, `mobile`, or `all` / `none` | `apple-vision,tesseract,browser,mobile` (ONNX off until an adapter and benchmarks exist) |

Values are case-insensitive and trimmed; unknown names are ignored. `OCR_ENABLED` (kept for existing consumers) is
true only when the overall switch is on **and** at least one workflow **and** one engine family are on.
Production builds leave `VITE_BILLIE_OCR_ENABLED` unset, so nothing changes there.

Workflow to document type: `receipt → receipt`, `account_screenshot → account_screenshot`,
`scanned_pdf → statement` (scanned statement PDFs and statement photos in Import). The `generic` document type
is allowed when any workflow is on.

The lead wires `BILLIE_OCR_WORKFLOWS` / `BILLIE_OCR_ENGINES` in `scripts/tauri.mjs` the same way as
`BILLIE_OCR_ENABLED` (see docs/handoff/ocr/agent-4-architecture.md).

## 5. Integration with the app

`services/ocrEngine.ts` keeps its public API:

- `initOcrEngine()` detects the platform, registers this platform's engines in an orchestrator
  (`registerPlatformEngines`) and returns an `OcrEngine`-compatible **facade**.
- `ocrEngine(workflow?)` returns the facade (bound to the workflow's document type), or `null` when OCR or that
  workflow is off, or before initialisation.
- `registerOcrEngine(engine | null)` (tests and adapters) builds an orchestrator holding just that engine.

The facade's `info.id` is the first-priority engine's id (so `prepareOcr()` still recognises Apple Vision).
Errors are mapped for v1 consumers: `disabled` / `no_engine` / `unavailable` become `OcrUnavailableError`;
cancellation is an `AbortError`; everything else is an `OcrEngineError`, which consumers treat as a failed read.

Registration today (`orchestrator/platformEngines.ts`):

| Detected platform | Registered | Notes |
| --- | --- | --- |
| macOS, `ocr_capabilities` says Vision | `apple-vision` (priority 5; 0 for receipts and account screenshots), `ppocr-v6-small` (priority 2, when the build ships the ONNX adapter and `onnx` is on), `tesseract-js` (last resort, never for ja/ko) | `VISION_EMBEDS_TESSERACT_FALLBACK = false` since Stage C |
| Windows, Linux, Web | `ppocr-v6-small` (as above), then `tesseract-js` | |
| macOS without Vision, Windows, Linux | `tesseract-js` (family `tesseract`) | |
| Web (plain browser with Worker) | `tesseract-js` (family `browser`) | |
| iOS | `apple-vision` via billie-ocr plugin (family `mobile`) | |
| Android | `mlkit-text-v2` via billie-ocr plugin (family `mobile`) | |

Since Stage C (2026-12-02) the orchestrator owns all fallback on the Mac. How Vision's native codes are mapped
(`orchestrator/visionEngine.ts`, pinned against the real adapter in `test/ocrOrchestrator/visionStageC.test.ts`):

| Native answer | Adapter reports | Orchestrator |
| --- | --- | --- |
| `ocr_preparing`, `ocr_busy`, `engine_unavailable` | pages `engine_unavailable`, no further page sent | **hold** (10 s, doubling), breaker untouched; Tesseract reads the document; one `fallback` event |
| `ocr_timeout`, the adapter's own 20 s deadline, `ocr_crashed` | pages `recognition_failed` | output marked `health: "fault"`: **one breaker fault**; the failed pages go to Tesseract |
| `recognition_failed`, `too_large`, ... | page errors | about the page: no hold, no fault; engine-specific codes still fall back |

Vision pages containing a garbled numeric token are listed in `reread` and read again by the next engine (D-20), and
Vision is given only one script's languages (D-21).

`health()` asks `ocr_status` before every attempt: `preparing`, `failed` or `compilerBusy` means Vision is passed over
at once (no request, no deadline, no hold needed, `fallback` event emitted); `idle` starts `ocr_prepare` and the
request is still tried; `ready` reads. The previous arrangement (Vision embedding Tesseract, Tesseract on standby) is
kept behind `VISION_EMBEDS_TESSERACT_FALLBACK = true` for a one-line revert.

The Rails pages' browser bundle (`src/railsOcr.ts`, `bin/build-web-ocr`) still calls Tesseract directly; moving it
onto the orchestrator is optional and only needs the same registration call with the `browser` family.

## 5a. OCR asset integrity in browsers (QA D-04, D-13)

The build emits `ocr/manifest.json` next to the Tesseract assets (`ocrAssets.ts`: SHA-256 of every file in
Subresource Integrity format, and a 16-hex `version` derived from them). `public/ocr-sw.js` reads the manifest
network-first (last verified copy when offline), names its cache `billie-ocr-assets-<version>`, deletes other
versions, and caches or serves from the network only assets whose bytes match; a mismatch is refused with 502.
Unknown files and builds without a manifest are passed through and never cached. The installed apps load bundled
files and do not use the service worker. Not covered: the very first load in a browser tab before the service
worker controls the page (the worker fetches directly), which is the browser's normal same-origin trust.

## 6. Adding an engine (for example ONNX PP-OCR / RapidOCR)

The engine never touches financial logic. It produces `OcrEngineOutput` and nothing else.

**In the WebView (onnxruntime-web, WASM or WebGPU)** — Windows, Linux, Web, and as an alternative on macOS:

1. Add `src/services/ocr/onnxEngine.ts` implementing `OcrEngineV2` with
   `descriptor = { id: "onnx-ppocr-v5", family: "onnx", platforms: [...], languages: [...], documentTypes: [...],
   readingOrder: "geometric" }`.
2. `available()`: check WebAssembly (and WebGPU if required) and that the model files are bundled; do not load them.
3. `initialize(signal)`: create the inference sessions (detector, recogniser, optional classifier) in a Worker;
   honour the signal. `shutdown()` terminates the Worker. `cancel()` terminates the in-flight run (a Worker that
   cannot be interrupted is terminated and recreated on the next `initialize()`).
4. `recognize()`: per page, detection boxes become `OcrLine` boxes (plus `polygon` for rotated boxes),
   recognition scores become `confidence`; report per-page failures in `errors`, not as exceptions.
5. Ship models as app assets (never from a CDN at run time), add them to the OCR asset list, and record the
   model version in `descriptor.version`.
6. Register it in `platformEngines.ts` with a priority and deadlines, and turn the `onnx` family on in
   `VITE_BILLIE_OCR_ENGINES` for Development only.

**In Rust (ort crate)** — macOS/Windows/Linux desktop:

1. Run the model in a supervised child process like `src-tauri/src/ocr/vision_process.rs` (deadline, kill on
   cancel, restart after a crash), exposing `ocr_onnx_capabilities`, `ocr_onnx_recognize_image`, `ocr_onnx_cancel`
   commands that return the v1 JSON shape.
2. In TypeScript, write a thin adapter like `appleVisionDesktopEngine` (invoke per page, `parseOcrResult`), wrap it
   with `adaptLegacyEngine` or implement `OcrEngineV2` directly, and register it as above.

Checklist for any engine: device-only; id matches the pattern; no network; outputs pass `parseOcrResult`;
fake-engine tests for cancel and timeout pass; confidences documented as that engine's own scale.

## 7. Platform capability table (provisional until benchmarks land)

| Platform | Shell | Primary today | Fallback today | Candidates under evaluation | Notes |
| --- | --- | --- | --- | --- | --- |
| macOS | Tauri (WKWebView) | Apple Vision, supervised child process | Tesseract WASM (inside the Vision adapter) | ONNX PP-OCR (WebView or Rust) | Vision models prepared once (`ocr_prepare`) |
| Windows | Tauri (WebView2) | Tesseract WASM | none | ONNX PP-OCR; Windows.Media.Ocr (not implemented) | |
| Linux | Tauri (WebKitGTK) | Tesseract WASM | none | ONNX PP-OCR | WebKitGTK WASM performance unmeasured |
| WebApp | browser | Tesseract WASM (service-worker cache) | none | ONNX PP-OCR web (download size is the constraint) | |
| iOS | Tauri mobile | Apple Vision (billie-ocr plugin) | none | none | |
| Android | Tauri mobile | ML Kit Text Recognition v2 (bundled models) | none | none | |

## 8. Implementation status

| Piece | Where | State |
| --- | --- | --- |
| Contract v2, unified result, legacy adapter | `packages/finance-core/src/ocr/contract.ts` | implemented, tested (`packages/finance-core/test/ocrContract.test.ts`) |
| Orchestrator, queue, breaker, statistics, platform detection | `clients/universal/src/services/ocr/orchestrator/` | implemented, tested with fake engines (`clients/universal/test/ocrOrchestrator/`) |
| Capability controls | `clients/universal/src/services/ocrFeature.ts` | implemented, tested; the two new env names still need wiring in `scripts/tauri.mjs` (lead) |
| Facade behind `ocrEngine()` / `initOcrEngine()` / `registerOcrEngine()` | `clients/universal/src/services/ocrEngine.ts` | integrated; existing OCR consumer tests pass unchanged |
| Per-workflow use by consumers (`ocrEngine("receipt")`, `ocrWorkflowEnabled`) | receipt, import, account capture, pages | not yet: consumers still call `ocrEngine()` (generic) and gate UI on `OCR_ENABLED` |
| Vision and Tesseract as separate engines (Stage C) | `platformEngines.ts`, `visionEngine.ts` | active; tested with the real adapter and a stand-in for the Tauri commands; not run in the installed app |
| Size policy | `finance-core/src/ocr/policy.ts`, orchestrator | implemented in the orchestrator; `readLocalDocument`, pdfRaster and engines must call it (owners) |
| Not-answering hold, standby Tesseract, health gate, explicit fallback events | orchestrator, `platformEngines.ts` | implemented, tested with fake engines |
| Progress events (`onEvent`) | contract, orchestrator, facade | implemented, tested |
| Asset manifest and verifying service worker | `ocrAssets.ts`, `public/ocr-sw.js` | implemented, tested in a sandbox (no real browser run) |
| Statistics-driven selection, correction signal from review | | not started (D-9) |
| Real-engine runs through the orchestrator on macOS | `test/ocrOrchestrator/realEngines.real.test.ts` (opt-in `BILLIE_OCR_REAL_ORCHESTRATOR=1`) | BLOCKED on this Mac: Vision could not prepare its models (D-17) |

Commits and test evidence: docs/handoff/ocr/agent-4-architecture.md.
