# Agent F2 — OCR performance (Stage F)

Label `claude-fc3986bc-f2`. Lead `claude-fc3986bc`. Status: IN PROGRESS (2026-12-03).

Claims: this note, `tools/ocr-bench/runners/product.ts`, `tools/ocr-bench/RESULTS.md`,
`clients/universal/src/services/ocr/onnx/ortRuntime.ts`, `clients/universal/src/services/ocr/onnx/workerCore.ts`.
`onnxEngine.ts` is claimed by F3 (requests below); the orchestrator by F4.

## Method

Scratch paired runner (not committed): one Node process loads the models once and runs every variant on each
document back to back in rotating order, so machine load hits every arm alike. WASM = the shipped runtime
(onnxruntime-web 1.31.1 extern build, 1 thread, no proxy). Accuracy of pipeline variants is scored with the bench's
own `score.score_doc`/`aggregate` on all 121 documents through onnxruntime-node (2 threads), which RESULTS.md §4
showed gives the same text as WASM on 120/121 documents. Load average is recorded with every run.

## Progress

- (filled in as results arrive)

## Requests

- Lead: no cargo, native-ORT or full vite build without asking first (lead message 2026-12-03, d779c0eb).
