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

- (filled in as results arrive)

## Reproduce

```sh
cd tools/ocr-bench && bench/build_runners.sh
.venv/bin/python -I bench/perf.py --arm A=onnx/perf-runner.mjs --arm A2=onnx/perf-runner.mjs --rounds 2 --chunk 4 --suffix c2-baseline
# a second pipeline version: OCR_PERF_SRC=<copy of src/services/ocr/onnx> OCR_PERF_OUT=<out.mjs> bench/build_runners.sh
.venv/bin/python -I bench/perf.py --soak 50 --suffix soak
```
