# Agent C: OCR performance (Stage F, C1/C2)

Label `claude-e5a1502e-c`, lead `claude-e5a1502e`. Tasks C1/C2 of docs/progress/OCR_STAGE_F.md §8.2.
Synthetic documents only. Status: IN PROGRESS (2026-12-06).

## Claims

`tools/ocr-bench/runners/perf.ts`, `tools/ocr-bench/bench/perf.py`, `tools/ocr-bench/bench/build_runners.sh`,
`tools/ocr-bench/RESULTS.md`, `tools/ocr-bench/results/c-performance.json`, this note.
Not claimed (lead): `worker.ts`, `workerCore.ts`, the orchestrator.

## Harness (C2) — committed 45162cc8

- `runners/perf.ts` drives the product Worker handler (`workerCore.ts`) on the shipped runtime (`ortRuntime.ts`,
  onnxruntime-web 1.31.1 extern wasm, 1 thread, no proxy). Differences from the app: assets read from disk instead of
  fetched; images decoded by pngjs/jpeg-js instead of createImageBitmap (decode time reported separately).
- `bench/perf.py`: document set = receipts, screenshots, statement pages (clean + multilingual + complex); chunks of 4
  documents; every chunk × round × arm is a fresh process (cold start → load → fixed probe page
  `en-receipt-retail-1` = "first page" → warm pages); arm order rotated per chunk; load average before/after every
  process; RSS sampled every 50 ms; CPU per page.
- Note: `load.ms.runtime` is ~0 because ORT initialises its wasm inside the first `createSession` (counted in `det`).

## Progress

- C2 baseline A/A (`perf@c2-baseline`, load 6–75, median 15): cold ready 688 ms (det/cls/rec sessions 325/104/113 ms),
  first page 5.9 s, warm receipt 5.3 s (P95 7.2), screenshot 7.0 s (9.5), statement page 15.1 s (22.2); recognition
  ~75 % of a page; RSS 362 MB loaded, peak 660 MB median / 1,035 MB max. A/A noise ±3 %. RESULTS §14 (b690562e).
- Soak (`perf@c2-soak50`): 50 statement pages in one Worker handler, RSS 262–874 MB, no upward trend, peak 932 MB.
- 50-page engine test with mid-document cancellation: `test/ocrOnnx/largeDocument.test.ts` (fa26a6a9).
- C1 rec floor 320 → 240 (6fe641ca, PIPELINE_VERSION 4): product-wasm 0 regressions on 121 / stress 25 / stressA 37
  (`product-wasm@c240`, `@c240stress`, `@c240A` vs `@a5after`, `@a5stress`, `@a5A`). Screens on node t1: 160 and 0
  each lost decimal points on short amounts (3–4 regressions), rejected. Paired wasm round 0: ×0.93 / ×0.87 / ×0.89.
  Full paired re-run with a pinned baseline bundle: `perf@c1-rec240b`.
- Prewarm: NOT done. Measured load is ~0.6 s and there is no first-page penalty, so prewarming on UI open would save
  < 1 s but hold ~360 MB whenever the OCR UI opens without being used (and the orchestrator/UI are lead-owned).
- Pitfall: `bench/build_runners.sh` rewrites `onnx/perf-runner.mjs`; never rebuild while a perf run uses it as an
  arm. Pin a baseline with `OCR_PERF_SRC=<git archive of the baseline> OCR_PERF_OUT=onnx/base-perf-runner.mjs`.

## Reproduce

```sh
cd tools/ocr-bench && bench/build_runners.sh
.venv/bin/python -I bench/perf.py --arm A=onnx/perf-runner.mjs --arm A2=onnx/perf-runner.mjs --rounds 2 --chunk 4 --suffix c2-baseline
# a second pipeline version: OCR_PERF_SRC=<copy of src/services/ocr/onnx> OCR_PERF_OUT=<out.mjs> bench/build_runners.sh
.venv/bin/python -I bench/perf.py --soak 50 --suffix soak
```
