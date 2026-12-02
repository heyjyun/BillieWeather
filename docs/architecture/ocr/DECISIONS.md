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

## D-13 Vision with embedded fallback stays one engine until Agent 1 finishes (Accepted, temporary)

`VISION_EMBEDS_TESSERACT_FALLBACK = true` in `platformEngines.ts` registers the existing Vision adapter, which embeds
its own Tesseract fallback, as one engine. Switching to `false` registers Vision without fallback plus Tesseract as
a separate engine. Only registration code changes.
