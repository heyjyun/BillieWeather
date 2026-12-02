# Agent 3 — OCR candidate installation, experimentation and benchmarking

Label `claude-fc3986bc-a3`. Claims: `tools/ocr-bench`, `docs/handoff/ocr/agent-3-benchmark.md`.
Status: DONE (2026-12-02).

## Budget and constraints in force

- Disk stop line 4 GB free; lab may grow by at most 1.5 GB beyond the 239 MB it had at the pause.
- PaddlePaddle is NOT installed (lead decision 2026-12-02): PaddleOCR models are run as their official
  ONNX exports through ONNX Runtime.
- One Python venv only: `tools/ocr-bench/.venv` (uv, Python 3.12). Nothing global.
- Every commit on `main` ships to Production: only `tools/ocr-bench` and this note are committed.

## Done (2026-12-02)

- Lab `tools/ocr-bench` (418 MB on disk: .venv 212 MB, node_modules 105 MB after pruning the
  Linux/Windows ORT binaries and the WebGPU/JSPI WASM variants, models 78 MB, fixtures 21 MB).
- `.venv` (uv, Python 3.12): rapidocr 3.10.0, onnxruntime 1.32.0, pillow, numpy, reportlab, pypdfium2,
  psutil, rapidfuzz; exact pins in `requirements.lock.txt`. npm (lab only, `--ignore-scripts`):
  onnxruntime-node 1.31.1, onnxruntime-web 1.31.1, pngjs 7.0.0, jpeg-js 0.4.4.
- Generator `gen/generate.py` (seed 20261201, deterministic: two runs give identical SHA-256 for every
  file) → `fixtures/` 121 documents: clean 18, multilingual 35, degraded 54, complex 14.
  `bench/selftest.py` scores the truth as an engine: 0 of 121 not perfect (validates the extractor).
- Models in `models/` with SHA-256 checked (`models.lock.json`, `MODELS.md`), dictionaries exported.
  Dictionary gaps confirmed: Korean rec lacks ₩ ￥ 円 元; v6 small/tiny have no Hangul; v6 tiny has no kana.
- Runners: Tesseract.js via the app's adapter (esbuild bundle), Apple Vision CLI from the app's Swift
  sources (`bin/billie-vision-cli`, first run 122.8 s for ANE compile, then ~1 s/process), RapidOCR,
  and the no-Python pipeline `runners/onnx.ts` (onnxruntime-node and onnxruntime-web both work).
- PaddlePaddle NOT installed (lead decision); PaddleOCR is covered by its official ONNX models.

## Finished (2026-12-02)

- All engines run and scored: `tools/ocr-bench/RESULTS.md` (recommendation, tables, limitations),
  `results/` (summary.json/csv, tables.md, metrics per document, parity, robustness, package size,
  sweeps, Vision garbled-digit evidence). Raw engine output `results/raw/` is gitignored and still on disk.
- Commits: bd07f5d3 (lab), 866482c6 (scoring + first metrics), 5f9a2fde (RESULTS.md), plus the final
  sweeps/Vision-labelling commit.
- Lab size 469 MB. Nothing of mine is running. Vision was always run from the one fixed path
  `tools/ocr-bench/bin/billie-vision-cli`; a second probe binary I built once under `work/` is deleted.

## How to resume / extend

`tools/ocr-bench/README.md` has every command. Not done, in priority order: page-orientation model
(`PP-LCNet_x1_0_doc_ori`) for sideways photos; bicubic crops in the TypeScript pipeline (closes the
small Korean/tiny gap to Python); a real WebView/browser run of the WASM route; static INT8;
other seeds (`gen/generate.py --seed N --out <dir>`, then `run.py --fixtures <dir>`); a quiet-machine
latency run (`bench/latency.sh`).

## Requests to the lead

- Agent 6 runs `billie-vision-cli` processes at the same time as my runs; latency numbers carry that
  contention (noted in RESULTS.md).

- Vision returns right-aligned amounts with garbled last digits at confidence 1.0 (`tools/ocr-bench/results/vision-garbled-digits.json`): the financial layer must validate amounts and not trust Vision's confidence.
- Korean ₩ is never output by any ONNX recogniser (dictionary gap): needs a W→₩ rule under a Korean hint.
