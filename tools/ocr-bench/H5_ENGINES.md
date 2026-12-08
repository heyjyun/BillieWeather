# H5 real-engine data set (multi-engine fusion development)

Everything here is REAL engine output on SYNTHETIC documents (the seeded generator's invented receipts, screenshots and statements, plus
seeded degraded copies of them). No personal files, no network (every engine runs under `sandbox-exec` with networking denied), nothing sent anywhere.

## Regenerate (from `tools/ocr-bench`)

```sh
export PATH=$HOME/.local/bin:$PATH
mise exec node@24.15.0 -- npm ci --ignore-scripts                # onnxruntime-node ships its darwin-arm64 binary; no install script needed
mise exec node@24.15.0 -- sh bench/build_runners.sh              # esbuild bundles (build/, onnx/ are gitignored)
xcrun swiftc -O ../../clients/universal/src-tauri/ocr-apple/BillieVisionOCR.swift ../../clients/universal/src-tauri/ocr-apple/cli/main.swift -o bin/billie-vision-cli
xcrun swiftc -O runners/vision_levels.swift -o bin/billie-vision-levels-cli   # accurate|fast level CLI (new in H5)
.venv/bin/python -I bench/export_dicts.py                        # character lists next to the models (onnx runner needs them)
.venv/bin/python -I h5/make_variants.py                          # 249 images -> work/h5/ (gitignored): docs.json + img/*.lowq.jpg, *.skewblur.png
mise exec node@24.15.0 -- .venv/bin/python -I h5/run_engines.py  # ~25 min total; one engine at a time; --engines a,b, --force
.venv/bin/python -I h5/report.py                                  # index.json, truth/, baseline.json + printed tables
```
First run of a newly built Vision binary can take minutes (Neural Engine compile cached per executable name).

## Documents
249 images (119 single-image fixture documents; the 2 multi-page PDF statements are left out): classes: clean 18, multilingual 35, complex 12, orig-degraded 54 (the bench's own degraded tier: rot90/180, skew3, blur, lowres, thermal, crop, damage, jpeg, scan),
plus seeded variants (seed 20261208) of the 65 single-image clean/multilingual/complex documents:
`~lowq` (downscale 0.45-0.65 + JPEG q22-40) and `~skewblur` (rotate 1-3 deg, Gaussian blur 0.7-1.3, contrast x0.45-0.7). Parameters are in `index.json` (`variant_params`).
Variant images live in `work/h5/img/` (gitignored); originals in `fixtures/`.
Truth: `results/h5-engines/truth/<id>.json` (truth text lines, fields, printed amounts, rows, numeric tokens; segment boxes only for originals and `lowq`, null for `skewblur`).
Caveats: the `crop` fixtures are scored against the full-page truth text (CER is inflated there); truth text of two screenshots lacks nothing used by the metrics.

## Engines (macOS 27.2.1, Apple M6, Node 24.15.0, Python 3.12)
| name | what | version / files |
| --- | --- | --- |
| `vision-app` | Apple Vision accurate, the app's CLI incl. orientation probing, en-US/zh-Hans/zh-Hant | VNRecognizeTextRequest rev 3, OS 27.2.1 |
| `vision-fast` | Apple Vision fast level (`runners/vision_levels.swift`), no orientation probing, language list of the bench; the fast level only accepts the languages that it supports (recorded as `languagesUsed`, en-US only for most) | same |
| `tesseract` | tesseract.js 7.0.0 through the app's adapter (+ quarter-turn probe), eng+chi_sim+chi_tra `4.0.0_best_int` (sha256 45b4cb34.., b8a23f10.., 11fe2610..) | tesseract.js-core from clients/universal |
| `rapid-v6small` / `rapid-v6tiny` | PP-OCRv6 det+rec via RapidOCR 3.10.0, onnxruntime 1.32.0 (Python), + v2.0 0/180 classifier | PP-OCRv6_{det,rec}_small 090f04ab.., 6f327246.. ; _tiny f42c0fbd.., e16e242d.. |
| `rapid-v5mobile` | PP-OCRv5 mobile det + ch rec | 4d97c44a.., 5825fc7e.. |
| `rapid-v5latin` | PP-OCRv5 mobile det + latin rec, only documents in en/es/fr/de (167) | 4d97c44a.., b20bd37c.. |
| `onnx-node-v6small` / `-v6tiny` | the same PP-OCRv6 models through `runners/onnx.ts` on onnxruntime-node 1.31.1 (no Python); different pre/post-processing code, so not identical to RapidOCR | cls e47acedf.. |
All model hashes match `MODELS.md` / `models.lock.json`. Threads: OMP_NUM_THREADS=4.
Unavailable: system `tesseract` binary (not installed; `brew install` not authorized -- tesseract.js is the Tesseract used); no server-size PP-OCR model is present; no Korean documents run through `rapid-v5korean` (not requested).

## Output shape
`results/h5-engines/<engine>.json.gz`: `{engine, launcher, documents, wall_s, results: {<docId>: {ms, result: OcrResult-like}}}` where result =
`{pages:[{page,width,height,rotation,lines:[{text,confidence,x,y,width,height,words:[...]}]}], errors:[], unsupported:[]}` (the app's `OcrResult` page/line
shape, `packages/finance-core/src/universal/ocr.ts`; no `engine`/`languages` header inside per-document results except Vision's). Confidences and boxes are the engine's own.
PP-OCR engines give line-level boxes only (`words: []`), confidence = recognizer score; Apple Vision and Tesseract also give words. `index.json` lists every
(document, variant, engine) with file path, key, image path/size, ms, truth path. Document ids: `en-receipt-retail-1` (original), `en-receipt-retail-1~lowq`, `~skewblur`.
`ms` is per-document time inside a long-lived process (first document includes load; Vision's is output-line arrival time).

## Baseline
`baseline.json` (+ `baseline_table.txt`): definitions at the top of `h5/report.py`. Numeric tokens = amounts (2-decimal) and dates; truth-membership is
by token string per document; token boxes inside a line are interpolated by character offset, so alignment is approximate. "agree & wrong" = both engines read
the identical token and it is not a truth token of that document.
