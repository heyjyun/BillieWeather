# Agent 3 — OCR candidate installation, experimentation and benchmarking

Label `claude-fc3986bc-a3`. Claims: `tools/ocr-bench`, `docs/handoff/ocr/agent-3-benchmark.md`,
`clients/universal/src/services/ocr/onnx`, `clients/universal/test/ocrOnnx`, `clients/universal/ocrAssets.ts`,
`clients/universal/.gitignore`, `clients/universal/test/privacy.test.ts`.
Status: product engine DONE (2026-12-03, replacement Agent 3 after the usage-limit pause).

## Product engine `ppocr-v6-small` (2026-12-03)

Commits: `f50d1207` (engine, fetch script, lock, dictionary, asset gating, tests), `38f9ac90` (ONNX build gate
`virtual:billie-ocr-onnx`, lead decision), plus the lab/bench commit that follows this note.

- `src/services/ocr/onnx/`
  - `pipeline.ts`: pure pipeline (resize, DB post-process, min-area rect + unclip, bicubic crops, 0/180 cls, CTC).
    Long side 1536, FP32. Shared by the Worker, the tests and the bench (`tools/ocr-bench/runners/product.ts`).
  - `workerCore.ts`: Worker protocol (load / page), browser-free; `worker.ts`: the dedicated module Worker.
  - `ortRuntime.ts`: ORT Web 1.31.1, `numThreads=1`, `proxy=false`, wasm EP. Imports ORT's **extern-wasm**
    build (`dist/ort.wasm.min.mjs`) by relative path: the default `/wasm` bundle names its .wasm through
    `new URL(..., import.meta.url)`, which made Vite copy 14.8 MB into every build containing the Worker. The
    `.wasm` and its `.mjs` glue are loaded at run time from `ocr/onnx/` (gated assets). CSP needs nothing new
    (`script-src 'self' 'wasm-unsafe-eval'`).
  - `onnxEngine.ts`: `ppocrV6SmallEngineV2(options)` (OcrEngineV2: descriptor id `ppocr-v6-small`, family `onnx`,
    platforms macos/windows/linux/web, languages en zh-Hans zh-Hant ja es fr de; available() reads
    `ocr/manifest.json` only; initialize/recognize/cancel/shutdown/health; load failure → `init_failed`,
    load timeout → `init_timeout`, aborted load → `cancelled` (AbortError); hung/crashed page → page error +
    `health: "fault"`; cancel terminates the Worker) and the v1 face `ppocrV6SmallEngine`. Relative asset
    base is made absolute before it reaches the Worker (the Worker's URL differs from the page's).
  - `models/fetch-models.mjs` + `models.lock.json` + committed `PP-OCRv6_rec_small.dict.txt`. Sources: target,
    cache `~/.cache/billieweather/ocr-models` (or `$BILLIE_OCR_MODEL_CACHE`), committed dict, lab copy, URL.
    `--check`, `--offline`, `--out`; wrong bytes deleted; exit 1 on any mismatch/missing.
- `ocrAssets.ts`: `ppocrAssetsWanted(env)` (OCR on + engines name onnx/all) AND every model verified →
  6 assets under `ocr/onnx/`; otherwise none. `virtual:billie-ocr-onnx` exports `{ onnx: () => import(onnxEngine.ts) }`
  only then (and never on iOS/Android), else `{}`. Verified with `vite build` + the real plugin: OCR unset →
  no Worker, no onnxruntime code, no ort-wasm; OCR on + onnx → onnxEngine + worker chunks and 6 assets in the manifest.
- Shipped size when on: models 31.75 MB (det 9.93, rec 21.23, cls 0.59 MB) + dict 0.07 MB + ORT wasm 14.85 MB
  + glue 0.02 MB ≈ **46.7 MB**; JS: Worker chunk 64 KB, engine chunk ~57 KB. When off: 0.
- Not wired into the app yet: Agent 4/lead add the `virtual:billie-ocr-onnx` declaration and switch `ONNX_MODULES`
  in `ocrEngine.ts`. OCR stays off by default (default engine list leaves onnx out).

Tests (`cd clients/universal && npx vitest run test/ocrOnnx --maxWorkers=2`): 5 files, 50 tests PASS, incl. the
real-model test (us-debit-credit.png: 16/16 amounts, 8/8 dates, 8/8 descriptions; zh-cn.png 12/12 amounts;
~8–12 s per 1700×984 page on 1 WASM thread in Node). Skip path checked with `BILLIE_OCR_TEST_NO_MODELS=1`
(4 skipped, each with its reason). `npm run -s typecheck` clean.

Bench of the shipped engine (`tools/ocr-bench/RESULTS.md` §11, `bench/run.py product-wasm`, OMP_NUM_THREADS=4):
121/121 documents; amounts exact 100 / 99.8 / 99.2 / 100 % (clean / multilingual / degraded / complex), equal to or
better than the spike; statement rows clean 100 %. Latency was taken at load average 17–33: full run warm receipt
median 12.0 s, statement page 20.7 s; back to back with the spike's 1-thread WASM on the 18-doc subset 9.6 s vs
8.4 s (receipt) and 19.8 s vs 23.5 s (statement), so no pipeline regression; quiet-machine expectation ≈ 4.9 s /
10.7 s (FAIL vs 2 s, accepted in Stage B). Peak RSS 562–839 MB. The killed previous `product-node` partial run is
kept as `results/raw/product-node.failed-killed.*` (excluded from scoring). Disk: no large artefacts written;
stale `$TMPDIR/ocrbench-*` dirs deleted.

Reproduce: `cd tools/ocr-bench && bench/build_runners.sh && OMP_NUM_THREADS=4 .venv/bin/python -I bench/run.py product-wasm
&& .venv/bin/python -I bench/score.py`.

Open problems:
- `test/privacy.test.ts` still fails 2 tests because of `src/insights/api.ts` / `src/pages/Insights.tsx`
  (AI Insight 2.0, ed801830, another session): not OCR. The OCR Worker is now a reviewed network file with its own test.
- Not tested: a real WebView/browser run of worker.ts (createImageBitmap/OffscreenCanvas decode, module Worker
  in WKWebView/WebView2), HEIC/TIFF decode per platform, memory in the WebView.
- Korean, sideways pages: unchanged gaps (Stage B items 4–5).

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
