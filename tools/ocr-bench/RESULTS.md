# OCR benchmark results

Agent 3 (`claude-fc3986bc-a3`), measured 2026-12-02 on one Mac (Apple Silicon, 10 cores, 24 GB,
macOS 27.2.1). Reproduction: [README.md](README.md). Every table below is generated from files in
`results/` (`summary.json`, `tables.md`, `parity.json`, `robustness.json`, `package_size.json`,
`sweeps.json`, `metrics/<engine>.json` per document). Full tables with every column:
[results/tables.md](results/tables.md).

Status words: **PASS/FAIL** against the owner's reference targets (amounts ≥ 99 % exact and
critical fields ≥ 98 % on clean supported fixtures; warm receipt/screenshot ≤ 2 s), **NOT TESTED**
where nothing was measured. Tiers are never blended.

## 1. Answer in five lines

1. **PP-OCRv6 small on ONNX Runtime is the most accurate reader of amounts in every tier**: 345/345
   clean amounts exact, 99.8 % multilingual, 99.0–99.3 % degraded, 100 % complex. Apple Vision reads
   93.9 % of clean amounts and Tesseract.js 98.8 %; both FAIL the 99 % target.
2. **The no-Python route reproduces the Python reference.** `runners/onnx.ts` (plain TypeScript
   pre/post-processing, no OpenCV) on onnxruntime-node gives text identical to RapidOCR on all 18 clean
   documents (838/838 lines) and the same amount accuracy in every tier within 0.3 points;
   onnxruntime-web (WASM) output is identical to onnxruntime-node on 120 of 121 documents.
3. **Apple Vision has a defect that matters for money**: on statements and tables it returns
   right-aligned numbers with the last digits replaced by accented letters (`36,237.9łł`,
   `52.175,3ą`) at confidence 1.0 — 104 lines in the run, 20 of the 21 clean-tier amount misses.
   It is independent of the language list, of language correction and of image scale
   (`results/vision-garbled-digits.json`). Vision also reads multi-column pages column-first
   (reading order 71.5 % against 100 % for the others).
4. **Speed**: Vision 0.34 s warm, PP-OCRv6 small native 1.0–1.25 s (PASS), PP-OCRv6 tiny 0.35–0.5 s,
   Tesseract.js 1.06 s median on English but 13–89 s on CJK pages, WASM 2.3 s with 4 threads and
   4.9 s with 1 thread (FAIL the 2 s target). All latency was taken with the machine at load
   average 8–10 from other sessions, so these are upper bounds.
5. **Cost**: PP-OCRv6 small adds 31.8 MB of models plus an ONNX Runtime library (45.3 MB macOS
   arm64 as shipped on npm; 14.9 MB WASM for the browser) and 1.0–1.4 GB peak RSS at the default
   detection size. Korean needs a second 13.5 MB recogniser and a language hint.

## 2. Accuracy by tier

CER after NFKC/whitespace normalisation on engine-neutral reading order; "amounts" = printed
amounts found with the exact signed value; "critical" = date + currency + total from one simple
extractor; "rows" = statement rows with date, amount and balance all exact.

| Tier (docs) | Metric | `vision-app` | `tesseract` | `rapid-v6small` (Python) | `onnx-node-v6small` (no Python) | `onnx-wasm-v6small` | `rapid-v6tiny` | `rapid-v5mobile` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| clean (18) | CER % | 0.59 | 0.48 | **0.12** | **0.12** | **0.12** | 0.31 | 0.27 |
| | amounts exact % (345) | 93.9 FAIL | 98.8 FAIL | **100.0** PASS | **100.0** PASS | **100.0** PASS | 100.0 | 100.0 |
| | critical fields % | 100.0 | 98.1 | 100.0 | 100.0 | 100.0 | 100.0 | 100.0 |
| | statement rows % (80) | 81.2 | 93.8 | 100.0 | 100.0 | 100.0 | 100.0 | 98.8 |
| | reading order % | 71.5 | 100.0 | 100.0 | 100.0 | 100.0 | 100.0 | 100.0 |
| multilingual (35) | CER % | 6.65 | 18.69 | 3.80 (1.54 with Korean route) | 3.81 (1.75) | 3.81 | 6.35 | 4.76 |
| | amounts exact % (513) | 95.9 | 89.3 | 99.8 | 99.8 | 99.8 | 100.0 | 99.8 |
| | currency symbol kept % | 85.3 | 95.0 | 85.7 | 85.7 | 85.7 | 85.7 | 85.2 |
| | critical fields % | 89.5 | 72.4 | 90.5 (93.3) | 90.5 (92.4) | 90.5 | 82.9 | 90.5 |
| | merchant % | 77.1 | 51.4 | 85.7 (97.1) | 85.7 (97.1) | 85.7 | 71.4 | 80.0 |
| | statement rows % (112) | 89.3 | 98.2 | 99.1 | 99.1 | 99.1 | 100.0 | 99.1 |
| degraded (54) | CER % | 19.03 | 17.06 | 20.86 | 21.08 | 21.08 | 21.02 | 21.15 |
| | amounts exact % (724) | 93.0 | 77.9 | **99.3** | **99.0** | **99.0** | 97.9 | 98.6 |
| | critical fields % | 96.7 | 86.9 | 92.8 | 92.2 | 92.2 | 90.8 | 92.8 |
| | statement rows % | 60.4 | 57.6 | 66.0 | 65.3 | 65.3 | 61.8 | 59.7 |
| complex (14) | CER % | 1.05 | 3.42 | **0.17** | **0.17** | **0.17** | 1.50 | 0.60 |
| | amounts exact % (457) | 92.3 | 94.7 | **100.0** | **100.0** | **100.0** | 97.4 | 100.0 |
| | critical fields % | 100.0 | 97.2 | 97.2 | 97.2 | 97.2 | 100.0 | 100.0 |
| | statement rows % | 80.0 | 88.8 | 100.0 | 100.0 | 100.0 | 100.0 | 100.0 |

`vision-app` and `tesseract` are the app's current configurations (languages en, zh-Hans, zh-Hant).
Detection recall/precision are 99–100 % for every engine on clean and complex tiers
(`results/tables.md`); detection is not what separates the engines, recognition is.

The degraded-tier CER of about 20 % for every engine is dominated by rot90, rot180 and skew3, where
the engine-neutral row grouper (axis-aligned boxes, no deskew) puts correct text in the wrong order;
amounts, which do not depend on order, stay at 97.6–100 % for PP-OCR there. Per degradation
(CER % / amounts exact %):

| engine | rot90 | rot180 | skew3 | blur | lowres | thermal | crop | damage | jpeg | scan |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `vision-app` | 53.4 / 95.1 | 74.2 / 98.7 | 21.1 / 93.8 | 3.5 / 71.1 | 6.9 / 92.3 | 0.4 / 100 | 0.7 / 96.1 | 0.9 / 95.1 | 6.4 / 97.6 | 0.8 / 95.6 |
| `tesseract` | 31.0 / 85.4 | 81.7 / 42.3 | 16.8 / 97.5 | 8.1 / 39.8 | 3.7 / 62.8 | 4.0 / 79.5 | 3.2 / 96.1 | 1.8 / 100 | 0.8 / 97.6 | 3.3 / 85.3 |
| `rapid-v6small` | 82.7 / 97.6 | 77.1 / 100 | 18.8 / 100 | 0.5 / 96.4 | 0.3 / 100 | 0.6 / 100 | 0.3 / 100 | 3.0 / 100 | 0.4 / 100 | 0.2 / 100 |
| `onnx-node-v6small` | 82.8 / 97.6 | 77.1 / 100 | 19.3 / 100 | 0.8 / 94.0 | 0.4 / 100 | 0.7 / 100 | 0.3 / 100 | 3.9 / 100 | 0.4 / 100 | 0.2 / 100 |
| `rapid-v6tiny` | 82.6 / 97.6 | 77.3 / 100 | 18.0 / 100 | 1.7 / 89.2 | 1.1 / 98.7 | 1.0 / 100 | 0.9 / 100 | 1.2 / 100 | 0.9 / 100 | 1.7 / 95.6 |

Page rotation: the PP-OCR pipeline has no page-orientation step. Upside-down pages are read
correctly line by line (the 0/180 line classifier) but boxes stay in the rotated frame; sideways
pages are read through rotated crops whose direction is a guess (CER 83 %). A four-way orientation
step (the 6.8 MB `PP-LCNet_x1_0_doc_ori` model, or a probe like the app's Tesseract adapter) is
needed before this engine can take photos: **NOT TESTED**.

### Languages (multilingual tier, CER % / amounts exact %)

| engine | zh-Hans | zh-Hant | ja | ko | es | fr | de |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `vision-app` (en, zh-Hans, zh-Hant) | 1.07 / 100 | 22.77 / 91.7 | 1.44 / 92.1 | 35.93 / 98.7 | 0.52 / 95.9 | 0.24 / 97.3 | 0.36 / 95.8 |
| `vision-all` (8 languages) | 70.71 / 26.4 | 100 / 0 | 1.44 / 92.1 | 77.96 / 41.3 | 0.52 / 95.9 | 0.24 / 97.3 | 0.36 / 95.8 |
| `tesseract` (eng + chi_sim + chi_tra) | 4.52 / 93.1 | 2.62 / 97.2 | 72.34 / 73.7 | 78.04 / 70.7 | 2.97 / 94.5 | 2.00 / 97.3 | 2.43 / 100 |
| `rapid-v6small` | 0.84 / 100 | 0.98 / 98.6 | 0.57 / 100 | 30.74 / 100 | 0.28 / 100 | 0.20 / 100 | 0.20 / 100 |
| `rapid-v6small+ko` (Korean hint) | 0.84 / 100 | 0.98 / 98.6 | 0.57 / 100 | 10.46 / 100 | 0.28 / 100 | 0.20 / 100 | 0.20 / 100 |
| `onnx-node-v6small+ko` | 0.84 / 100 | 0.98 / 98.6 | 0.57 / 100 | 12.35 / 98.7 | 0.28 / 100 | 0.24 / 100 | 0.16 / 100 |
| `rapid-v6tiny` | 1.15 / 100 | 4.50 / 100 | 16.95 / 100 | 32.42 / 100 | 0.56 / 100 | 0.84 / 100 | 0.40 / 100 |
| `rapid-v5mobile` | 1.38 / 100 | 1.23 / 98.6 | 0.86 / 100 | 31.02 / 100 | 1.84 / 100 | 1.60 / 100 | 1.46 / 100 |

- One PP-OCRv6 small recogniser covers Simplified and Traditional Chinese, Japanese and the three
  Latin languages with accents; no script switching and no second pass is needed (Tesseract needs
  two passes for Chinese and still mixes them up).
- **Vision's language list is not additive.** Adding ja-JP, ko-KR, es, fr, de to the app's three
  languages destroys Chinese (zh-Hans CER 1.07 → 70.71 %, zh-Hant → 100 %) and does not make Korean
  usable. Vision must be given the document's language(s), not "everything".
- With the app's list, Vision outputs Simplified characters for Traditional text (zh-Hant CER 22.8 %).
- **Korean**: PP-OCRv6 has no Hangul in its dictionary. On Korean pages it does not fail loudly:
  it returns 157 lines for 205 truth segments, digits intact, Hangul silently dropped, median line
  confidence 1.0 (only 15 % of lines below 0.8). A language hint is therefore mandatory; confidence
  cannot be used to detect Korean. The Korean recogniser (PP-OCRv5) reads Hangul at CER 10.5 %
  (12.4 % in the TypeScript pipeline), amounts 100 % / 98.7 %.
- Tesseract.js as shipped cannot read Japanese or Korean (CER 72–78 %) and loses accents
  (`CAFETERIA DONA ALBA`, `Briicke`), which costs it the merchant field (51.4 %).

## 3. Money: errors by kind

Counts of truth amounts that were not found with the exact signed value. "digit" = a number with
the same length but different digits was found instead; "decimal" = same digits, decimal point
lost; "sign" = right magnitude, wrong sign; "dropped" = nothing close.

| Tier | engine | amounts | exact % | sign | decimal | digit | dropped | printed with symbol | symbol kept % |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| clean | `vision-app` | 345 | 93.9 | 0 | 0 | 20 | 1 | 70 | 100 |
| clean | `tesseract` | 345 | 98.8 | 0 | 2 | 0 | 2 | 70 | 100 |
| clean | `rapid-v6small` / `onnx-node-v6small` / `onnx-wasm-v6small` | 345 | 100.0 | 0 | 0 | 0 | 0 | 70 | 100 |
| clean | `rapid-v6tiny` / `rapid-v5mobile` | 345 | 100.0 | 0 | 0 | 0 | 0 | 70 | 100 |
| multilingual | `vision-app` | 513 | 95.9 | 3 | 0 | 4 | 14 | 184 | 85.3 |
| multilingual | `tesseract` | 513 | 89.3 | 1 | 7 | 0 | 47 | 140 | 95.0 |
| multilingual | `rapid-v6small` (+ko the same) | 513 | 99.8 | 0 | 0 | 0 | 1 | 189 | 85.7 |
| multilingual | `onnx-node-v6small+ko` | 513 | 99.6 | 0 | 0 | 0 | 2 | 188 | 86.2 |
| degraded | `vision-app` | 724 | 93.0 | 4 | 0 | 25 | 22 | 179 | 99.4 |
| degraded | `tesseract` | 724 | 77.9 | 19 | 29 | 19 | 93 | 143 | 97.9 |
| degraded | `rapid-v6small` | 724 | 99.3 | 2 | 0 | 0 | 3 | 180 | 98.9 |
| degraded | `onnx-node-v6small` | 724 | 99.0 | 2 | 0 | 0 | 5 | 180 | 98.9 |
| complex | `vision-app` | 457 | 92.3 | 0 | 0 | 20 | 15 | 27 | 100 |
| complex | `tesseract` | 457 | 94.7 | 0 | 0 | 0 | 24 | 27 | 100 |
| complex | `rapid-v6small` / `onnx-node-v6small` | 457 | 100.0 | 0 | 0 | 0 | 0 | 28 | 100 |

"printed with symbol" counts only amounts whose value was found. What the misses are:

- **Negative styles** `-12.30`, `(12.30)`, `12.30-`, `45.00 DR/CR` and debit/credit columns: PP-OCRv6
  read every one of them on the clean statements (80/80 rows, sign included). Thin isolated minus
  signs were not dropped on clean input. In the degraded tier PP-OCRv6 small misses 5 of 724: 3 amounts
  dropped on the blurred statement and 2 "sign" errors on the sideways bank screenshot, where a
  neighbouring `-$` lands next to a `+$` amount in the rotated reading order (an ordering artefact).
- **Tesseract** loses decimal points (`442.55` → `44255`, `85,495.64` → `8549564`) — the most
  dangerous error class because the result is still a plausible number — 2 on clean, 7 on
  multilingual, 29 on degraded input.
- **Apple Vision**: 20 of 21 clean misses are the garbled-last-digits defect (section 1, item 3).
  The value is not silently wrong (letters appear in the number), so a numeric validator catches
  it, but the amount is lost and confidence gives no warning.
- **Currency symbols.** Every engine that was given Korean text returned `W` or `$` for `₩`
  (the Korean recogniser's dictionary has no ₩ ￥ 円 元; `MODELS.md`): 0 of 27 won signs survive.
  That is the whole 85.7 % "symbol kept" figure for PP-OCR in the multilingual tier — ¥, NT$, €, £
  and $ were kept 100 % of the time. A post-rule "W before digits in a Korean document is ₩" is
  required, and currency must never be inferred from the symbol alone for Korean.
- Number formats `1.234,56 €`, `1 234,56 €`, `¥3,280`, `NT$1,280` were read exactly by PP-OCRv6
  (es/fr/de/ja/zh 100 %, zh-Hant 98.6 %: one dropped 3-digit amount).

## 4. Does the no-Python route match Python? Yes

`runners/onnx.ts` + `runners/image.ts` are 413 lines of TypeScript with no native image
library: PNG/JPEG decode (pngjs, jpeg-js), bilinear resize, DB post-processing by connected
components + convex hull + rotating-calipers rectangle + analytic unclip, rotated crops, 0/180
classifier, batched CTC recognition with greedy decoding. Same models, same constants as RapidOCR.

| Comparison (candidate vs reference) | tier | documents identical | lines paired (IoU ≥ 0.5) | paired lines with identical text | mean IoU | text CER vs reference |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| onnx-node-v6small vs rapid-v6small | clean | 18/18 | 100 % (838) | 100 % | 0.953 | 0.000 % |
| | multilingual | 24/35 | 99.64 % | 98.24 % | 0.957 | 0.360 % |
| | complex | 12/14 | 100 % | 99.78 % | 0.954 | 0.021 % |
| | degraded | 31/54 | 100 % | 98.16 % | 0.961 | 0.506 % |
| onnx-wasm-v6small vs onnx-node-v6small | all tiers | 120/121 | 100 % | 99.95–100 % | 1.000 | ≤ 0.004 % |
| onnx-node-v6tiny vs rapid-v6tiny | clean | 14/18 | 100 % | 99.52 % | 0.950 | 0.051 % |
| onnx-node-v5korean vs rapid-v5korean | Korean (5) | 0/5 | 95.83 % | 92.93 % | 0.954 | 3.979 % |

The remaining differences are spaces inside a line (`Date:06/21/2026` / `Date: 06/21/2026`,
`WallAnchors` / `Wall Anchors`) on blurred or low-contrast input and they go both ways; they come
from bilinear instead of bicubic crops. Amount accuracy is the same within 0.3 points in every
tier (section 2). Two things are weaker and should be fixed in the product port, not accepted:
the Korean recogniser is more sensitive to the crop interpolation (CER 12.4 % vs 10.5 %, one more
dropped amount), and PP-OCRv6 tiny likewise (multilingual text identical on 93 % of lines). Use
bicubic crops in the Rust/WebView implementation.

Not covered by the spike: vertical padding for extreme aspect ratios, inner contours of the
detection map, word boxes, page orientation, a real browser (see limitations).

## 5. Latency, memory, CPU

Dedicated latency run (`bench/latency.sh`): 18 fixed documents (12 clean receipts/screenshots, 4
multilingual, 2 statements), one engine at a time, 3 cold starts, networking denied, 4 threads.
Load average during these runs was 7.7–10.5 because other sessions were building; every number is
therefore pessimistic, and the full-run numbers taken at load 27–52 are not used.

| engine | cold: new process → first result (s) | warm receipt/screenshot median (ms) | P95 (ms) | statement page median (ms) | peak RSS (MB) | cold-start RSS (MB) | CPU cores used | ≤ 2 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `vision-app` | 0.42 (steady state; see note) | 344 | 691 | 594 | 172 | 93 | 0.83 | PASS |
| `tesseract` | 1.13 | 1059 | 2774 | 2004 | 453 | 204 | 1.19 | PASS median, FAIL P95 |
| `rapid-v6small` (Python) | 1.27 | 1034 | 1384 | 2281 | 1307 | 462 | 3.73 | PASS |
| `onnx-node-v6small` (no Python) | 1.21 | 1249 | 1732 | 3443 | 1382 | 453 | 3.43 | PASS |
| `onnx-wasm-v6small`, 4 threads | 2.88 | 2272 | 3015 | 5448 | 1032 | 586 | 3.71 | FAIL |
| `onnx-wasm-v6small`, 1 thread | 4.57 | 4876 | 6439 | 10659 | 950 | 545 | 1.02 | FAIL |
| `rapid-v6tiny` | 0.71 | 350 | 427 | 753 | 1167 | 267 | 3.59 | PASS |
| `onnx-node-v6tiny` | 0.44 | 496 | 680 | 1139 | 1231 | 284 | 3.17 | PASS |
| `rapid-v5mobile` | 1.34 | 923 | 1180 | 2161 | 1304 | 396 | 3.74 | PASS |

Notes that change how these numbers should be read:

- **Apple Vision: steady state versus compile stall.** The 0.42 s cold start and 344 ms warm median
  are steady-state numbers, taken with the Neural Engine model cache warm. They do not include any
  model compilation. Separately, a first request that hit a Neural Engine compile took 58.6 s,
  111 s, 122.8 s, 127.9 s, 136.2 s and 171.7 s in six observations today; that is **compile-stall
  time, not recognition latency**, and it is not in the table. Agent 1 established the cause: every
  new executable name or bundle identity that calls Vision starts a compile, and the compile stalls
  every Vision client on the Mac for about two minutes. This lab used one fixed path and name
  (`bin/billie-vision-cli`) for all benchmark runs; the stalls it saw coincide with other sessions
  building their own Vision binaries, and with one probe binary of mine (the app source with
  language correction switched on, built once under `work/`, since deleted) that I should not
  have compiled to a second path. During one stall a whole run of 121 documents returned
  `recognition_failed` for every page after a 128 s first call
  (`results/raw/vision-app.failed-run1.jsonl`); it was repeated and the repeat is what is scored.
  Product consequence: the app's 20 s desktop timeout fires during a stall, so Vision needs the
  preparation step and a fallback reader. Vision's RSS excludes the system daemons that do the work.
- **Tesseract.js latency depends on the script.** The app creates and destroys a worker per
  document and re-reads Chinese pages with the second model, and re-reads low-confidence pages in
  three more orientations. English receipts take about 1 s; the five slowest documents in the full
  run took 53–89 s each (Japanese and Korean statements, the Japanese PDF, a Traditional Chinese scan and
  the two rotated English statements), all on one core.
- The no-Python pipeline spends its time in the recogniser (receipt: detection 116 ms, recognition
  699 ms, TypeScript post-processing 86 ms, classifier 33 ms on onnxruntime-node). Hand-written
  pre/post-processing is not the bottleneck.
- WASM multi-threading needs cross-origin isolation (SharedArrayBuffer). Without it the browser
  gets the 1-thread row.
- Peak RSS of 1.0–1.4 GB for PP-OCR comes from the detector running on the full 1170×2532
  screenshot and 1654×2339 statement with the memory arena disabled; section 7 measures what a
  smaller detection size costs in accuracy.

## 6. Size

Measured files (`results/package_size.json`, `results/ort-binary-sizes.txt`):

| Component | MB | gzip -9 MB |
| --- | ---: | ---: |
| Tesseract.js assets the app ships today (worker, 3 WASM cores, eng + chi_sim + chi_tra) | 18.1 | 10.7 |
| PP-OCRv6 small: det 9.9 + rec 21.2 + 0/180 classifier 0.6 + dictionary 0.07 | 31.8 | 27.1 |
| PP-OCRv6 tiny: det 1.8 + rec 4.5 + classifier + dictionary | 6.9 | 6.2 |
| Korean recogniser add-on (`korean_PP-OCRv5_mobile_rec` + dictionary) | 13.5 | 8.3 |
| ONNX Runtime 1.31.1 WASM (SIMD, threaded) + JS | 14.9 | 3.8 |
| ONNX Runtime 1.31.1 native library, macOS arm64 | 45.3 | 12.6 |
| same, Windows x64 `onnxruntime.dll` / arm64 | 31.7 / 32.8 | not measured |
| same, Linux x64 / arm64 `libonnxruntime.so` | 47.6 / 25.3 | not measured |
| Pipeline code (TypeScript bundle) | 0.02 | 0.005 |
| Apple Vision | 0 (part of the OS; 0.1 MB of Swift glue) | – |

Estimated package impact (sum of measured files; the app's own compression is not applied):

| Route | Added to the package | With Korean |
| --- | ---: | ---: |
| macOS/Windows/Linux, PP-OCRv6 small + native ORT (stock full build) | 77 / 64 / 79 MB | + 13.5 MB |
| Browser, PP-OCRv6 small + ORT WASM (downloaded and cached, not in the first load) | 46.7 MB (30.9 gzip) | + 13.5 MB (8.3 gzip) |
| Browser, PP-OCRv6 tiny + ORT WASM | 21.8 MB (10.0 gzip) | n/a (tiny has no Hangul or kana) |
| Lab runtime that will NOT ship: Python venv 253 MB (RapidOCR, OpenCV, NumPy) | – | – |

The native library sizes are the stock builds from the onnxruntime-node package. A reduced-operator
build for these three models would be smaller: **NOT TESTED**. What Rust `ort` links: **NOT TESTED**
(cargo was not allowed for this agent).

## 7. Configuration sweeps (Python reference, 28 documents)

`bench/sweeps.py`; subset = all clean documents, the six non-Korean multilingual statements and the
300-dpi PDF pages. See `results/sweeps.json`.

| configuration | CER % | amounts exact % (722) | critical fields % | rows exact % | page median ms | page P95 ms | RSS at end MB | load avg |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| default (min side 736, max side 2000, 4 threads, arena off) | 0.13 | 99.86 | 100.0 | 99.6 | 2077 | 3423 | 512 | 10.6 |
| threads 2 | 0.13 | 99.86 | 100.0 | 99.6 | 2838 | 4932 | 311 | 9.6 |
| threads 1 | 0.13 | 99.86 | 100.0 | 99.6 | 5390 | 8918 | 398 | 16.6 |
| arena on | 0.13 | 99.86 | 100.0 | 99.6 | 1918 | 3759 | 939 | 17.7 |
| det limit max 960 | 0.18 | 100.0 | 100.0 | 98.8 | 1394 | 1837 | 304 | 15.6 |
| det limit max 1536 | 0.12 | 100.0 | 100.0 | 100.0 | 1686 | 3210 | 620 | 15.0 |
| max side 4000 (no page downscale) | 0.18 | 99.86 | 100.0 | 98.8 | 2104 | 3619 | 1183 | 9.3 |
| no 0/180 classifier | 0.12 | 100.0 | 100.0 | 100.0 | 2511 | 3941 | 519 | 11.5 |
| INT8 dynamic rec | 1.23 | 98.89 | 92.6 | 97.1 | 2455 | 4895 | 390 | 16.3 |
| INT8 dynamic det+rec | 1.3 | 98.89 | 91.4 | 97.1 | 2138 | 4054 | 1080 | 18.4 |
| CoreML execution provider | 0.13 | 99.86 | 100.0 | 99.6 | 3035 | 5731 | 1655 | 15.8 |
| word boxes on | 0.13 | 99.86 | 100.0 | 99.6 | 2045 | 3436 | 477 | 13.7 |

The machine was at load average 9–18 during the sweeps, and each row ran at a different load, so
latency differences under about 30 % between rows are not significant. "RSS at end" is the
process's resident size after the last document, not the peak. What the sweeps do support:

- **Detection size** (shortlist question 7): limiting the long side to 1536 gave the best accuracy
  of all rows (amounts 722/722, rows 100 %) at less memory than the default; 960 kept every amount
  but lost statement rows (98.8 %) and is the fastest (1.4 s per page, 304 MB). Feeding 300-dpi
  pages without the 2000-px cap did not help (rows 98.8 %, 1.2 GB). A long-side limit of about 1536
  is the better default for A4 pages; tiling was NOT TESTED.
- **Threads** (question 9): 2 threads cost about 1.4× the 4-thread time, 1 thread about 2.6×;
  accuracy is identical. The arena setting changed memory (939 MB vs 512 MB at end) and not accuracy.
- **INT8** (question 10): dynamic quantisation of the recogniser is **not acceptable**: amounts
  99.86 → 98.89 %, critical fields 100 → 92.6 %, CER 0.13 → 1.23 %, and it was not faster. Static
  (calibrated) INT8 was NOT TESTED. Ship FP32.
- **CoreML execution provider** (question 12): same accuracy, slower (3.0 s vs 2.1 s median) and
  1.66 GB resident. Not worth a provider-specific build for these dynamic-shape models.
- **Word boxes** (question 8): RapidOCR's CTC-column word boxes cost nothing measurable (3,125 word
  boxes over the subset, same latency). Their geometric accuracy against truth was NOT TESTED; the
  TypeScript pipeline does not produce them yet.
- The 0/180 line classifier is not needed for upright documents (accuracy equal or better without
  it); it only matters for upside-down lines.
- **Small versus tiny** (question 4), from the main runs: on clean + multilingual screenshots tiny
  keeps every amount (100 %) but drops critical fields to 86.7 % (small 93.3 %) and CER rises from
  2.8 % to 4.7 %. Tiny is usable for English/Chinese screenshots where download size rules; not
  for Japanese (no kana) and not for statements on poor scans (degraded "scan" amounts 95.6 %).
- **Simplified versus Traditional** (question 6): PP-OCRv6 small outputs the glyph it sees (CER
  0.84 % / 0.98 %); no two-pass script workaround is needed.

## 8. Robustness

| engine | zero-byte file | random bytes | PNG truncated to half | valid file read afterwards | process exit | SIGTERM → gone (ms) | SIGKILL needed | orphan processes |
| --- | --- | --- | --- | --- | --- | ---: | --- | ---: |
| `tesseract` (app adapter) | `recognition_failed` | `recognition_failed` | `recognition_failed` | yes | 0 | 5.3 | no | 0 |
| `vision-app` | `decode_failed` | `decode_failed` | reads the decodable upper part (4 lines) | yes | 0 | 0.1 | no | 0 |
| `rapid-v6small` | exception caught | exception caught | exception caught | yes | 0 | 22.6 | no | 0 |
| `onnx-node-v6small` | `decode_failed` | `decode_failed` | `recognition_failed` | yes | 0 | 36.2 | no | 0 |
| `onnx-wasm-v6small` | `decode_failed` | `decode_failed` | `recognition_failed` | yes | 0 | 22.7 | no | 0 |

- **Offline**: every run in this report was made with `sandbox-exec … (deny network*)`; all engines
  produced their results with no network and with models loaded from local files only. PASS.
- **Cancellation**: no engine offers a cooperative cancel inside one inference call.
  `InferenceSession.run` (node and web) cannot be aborted; Tesseract.js stops by terminating its
  worker (what the app's adapter does); Vision has `VNRequest.cancel()` but the app's wrapper is
  synchronous. Every engine stopped within 40 ms of SIGTERM with no orphans, so the reliable
  cancel/timeout design is "one supervised worker process (or Web Worker) per engine, kill it",
  checked between pages.
- A truncated image is not an error for Vision: it returns the text of the part that decoded. The
  caller cannot tell a damaged file from a short one.

## 9. Recommendation

| Platform | Primary | Second reader / fallback | Evidence | Caveats |
| --- | --- | --- | --- | --- |
| macOS desktop | **PP-OCRv6 small on native ONNX Runtime**, in a supervised worker process, for statements, tables and receipts | Apple Vision as the fast first answer for screenshots/receipts and as an independent second reading; Tesseract.js only when neither is available | amounts 100 / 99.8 / 99.3 / 100 % vs Vision 93.9 / 95.9 / 93.0 / 92.3 %; rows 100 % vs 81 %; Vision's garbled digits at confidence 1.0; Vision stalls for 1–3 minutes when macOS compiles its models | + ~77 MB package; 1.0–1.4 GB peak RSS at default detection size; needs a page-orientation step |
| Windows, Linux desktop | **PP-OCRv6 small on native ONNX Runtime** | Tesseract.js (existing) | same accuracy evidence (the pipeline is platform-neutral); Tesseract FAILS the amount target and cannot read ja/ko | measured on macOS arm64 only; + 64–79 MB |
| Browser WebApp | **PP-OCRv6 small on onnxruntime-web in a Web Worker**, models self-hosted and cached | Tesseract.js (existing) | WASM output identical to native on 120/121 documents | 2.3 s (4 threads, needs cross-origin isolation) or 4.9 s (1 thread): FAILS the 2 s target; real browsers and WebGPU NOT TESTED; consider tiny (6.9 MB) for clean screenshots only |
| iOS | Apple Vision (existing) with numeric validation of every amount | PP-OCRv6 only if validation rejects too much | Vision is the only measured option there | Vision's defect was measured on macOS 27.2 only; iOS NOT TESTED |
| Android | NOT TESTED (ML Kit not available in this lab) | PP-OCRv6 small via ONNX Runtime is the measured alternative | – | – |

Configuration for the PP-OCRv6 route, as measured: det `PP-OCRv6_det_small`, rec
`PP-OCRv6_rec_small`, 0/180 classifier `ch_ppocr_mobile_v2.0_cls`, thresholds 0.3 / 0.5, unclip
1.6, dilation on, min side 736 / max side 2000, rec height 48, batch 6, text score 0.5, 4 intra-op
threads, memory arena off. Korean documents: swap the recogniser for
`korean_PP-OCRv5_mobile_rec` on a language hint and map a leading `W` to `₩`.

Rules the engine choice implies for the financial layer:

1. Never trust Vision's confidence for amounts; validate every amount as a number and re-read with
   PP-OCRv6 when validation fails or the two readers disagree.
2. Give Vision only the document's languages. The eight-language list breaks Chinese.
3. Do not offer Tesseract.js for Japanese, Korean or dark-mode screenshots (amounts 76.9 % on
   clean + multilingual screenshots, CER 22 %).
4. Treat `PP-OCRv6 tiny` as a download-size option for clean rendered text only: clean amounts
   100 %, but Japanese CER 17 % (no kana), degraded amounts 97.9 %, complex 97.4 %.
5. PP-OCRv5 mobile has no advantage over v6 small (same size class, worse Latin accents:
   WER 15 % vs 1.4 % on es/fr/de because its dictionary lacks Ñ Œ ¿ ¡).

## 10. Limitations of this benchmark

- **Synthetic documents only**, rendered with macOS fonts by one generator. Real receipts (thermal
  dot-matrix fonts, curl, perspective, glare, handwriting, stamps, logos) and real bank layouts are
  not represented. Clean-tier numbers are an upper bound for real documents.
- **Small sample**: 121 documents (18 clean, 35 multilingual, 54 degraded, 14 complex), 2,039
  amounts. One document is 3–7 % of a tier; 100 % here means "no error in 345 amounts", not 99.9 %.
  No confidence intervals were computed. Only seed 20261201 was run; larger tiers from other seeds
  were NOT TESTED.
- One simple, engine-neutral extractor and row grouper. They are deliberately not the app's
  `finance-core` logic; field and row numbers measure OCR quality through a fixed lens, not what the
  app will finally extract. Skewed and rotated pages are scored in whatever frame the engine
  reports, which penalises order-dependent metrics for all engines.
- Amount matching is a multiset match over the whole page (a value found anywhere counts), which is
  lenient; amounts printed without a symbol are not checked for currency.
- Detection precision/recall use a coverage rule that tolerates merged and split boxes; it cannot
  see over-segmentation.
- **Latency was measured on a busy machine** (load average 7.7–10.5; the first full runs at 27–52
  are not reported). Expect faster numbers on an idle machine; relative order is reliable, absolute
  values are upper bounds. One machine, one OS version, Apple Silicon only. No Windows, Linux, iOS
  or Android device was measured.
- ONNX Runtime versions differ slightly: Python 1.32.0, Node/WASM 1.31.1.
- The no-Python route was measured in **Node**, not in WKWebView, WebView2, WebKitGTK or a browser,
  and not through Rust `ort`. WebGPU, CoreML and DirectML providers through the shipping route:
  NOT TESTED. Image decoding in the spike uses pngjs/jpeg-js; a WebView would use the platform
  decoder; HEIC is not handled.
- **PaddlePaddle was not installed** (lead decision under the disk limit): "PaddleOCR" here means its
  official PP-OCR models exported to ONNX and run by ONNX Runtime (through RapidOCR and through the
  TypeScript pipeline), not the Paddle inference library.
- Tesseract.js was run in Node with the app's adapter; the quarter-turn probe uses a pngjs rotation
  in place of the WebView canvas. Only the app's three languages were loaded; Tesseract with jpn,
  kor, spa, fra, deu models was NOT TESTED.
- Apple Vision was run from the app's Swift sources through the test CLI, not through the Tauri
  worker; other sessions were running the same CLI concurrently, which may have contributed to the
  model-compile stalls (see section 5). Vision's first-ever cold start was not measured in isolation
  on a quiet machine: NOT TESTED as a clean number.
- Not measured at all: page-orientation model, word-level boxes for column reconstruction, static
  INT8 quantisation, tiling of very large pages, energy use, 12 MP photos, HEIC, multi-page PDFs
  beyond two pages, memory on a phone.

## 11. The shipped engine `ppocr-v6-small` (2026-12-03)

Engine `product-wasm` = the product code itself: `clients/universal/src/services/ocr/onnx/pipeline.ts` (bicubic
crops, long side 1536) on `ortRuntime.ts` (onnxruntime-web 1.31.1 extern-wasm build, **1 thread**, no proxy),
FP32 models from `models.lock.json`, run in Node by `runners/product.ts` over all 121 documents
(`bench/run.py product-wasm`; metrics `results/metrics/product-wasm.json`, `summary.json`).

| Tier | docs | amounts exact % | CER % | critical fields % | statement rows exact % |
| --- | --- | --- | --- | --- | --- |
| clean | 18 | 100.0 (= spike) | 0.12 | 100.0 | 100.0 |
| multilingual | 35 | 99.8 (= spike) | 3.87 | 90.5 | 98.2 (spike 99.1) |
| degraded | 54 | 99.2 (spike 99.0) | 21.04 | 92.2 | 66.0 (spike 65.3) |
| complex | 14 | 100.0 (= spike) | 0.19 | 97.2 | 100.0 |

121/121 documents returned; peak RSS 839 MB (full run), 562 MB on the latency subset (spike WASM: 749–1,032 MB).

Latency: the machine was at **load average 17–33** (10 cores) during these runs, so absolute times are not
comparable with section 5 (taken at 8–10). Full run: warm receipt/screenshot median 12.0 s (P95 33.7 s), statement
page 20.7 s, cold first result 8.3 s, CPU 0.55 of a core. To separate the pipeline from the load, the 18-document
latency subset was run back to back for both 1-thread WASM routes (`results/raw/*@paired.*`, gitignored):

| 18-doc subset, back to back | warm receipt median | P95 | statement page median | peak RSS | load before |
| --- | --- | --- | --- | --- | --- |
| product-wasm (shipped) | 9.6 s | 18.2 s | 19.8 s | 562 MB | 26.2 |
| onnx-wasm-v6small-t1 (spike) | 8.4 s | 16.2 s | 23.5 s | 749 MB | 21.5 |

The shipped pipeline costs about the same as the spike (it ran under the higher load); no regression. On a quiet
machine expect the section 5 figure for 1 WASM thread (about 4.9 s per receipt, 10.7 s per statement page):
**FAIL** against the 2 s target, as accepted in the Stage B selection (correctness over speed).

## 12. Page orientation, deskew and degraded rows (Stage F3, 2026-12-04)

Agent F3 (`claude-fc3986bc-f3`). Handoff: `docs/handoff/ocr/agent-f3-quality.md`. Summary JSON:
[results/f3-quality.json](results/f3-quality.json).

**Root cause of the 66.0 % degraded statement rows.** This comes from the per-row output of `product-wasm`. Of
144 rows, 49 were lost:

| rows lost | cause |
| ---: | --- |
| 32 | page orientation was missing (rot90, rot180): text read correctly in the wrong frame |
| 13 | skew3: rows grouped across a 3° tilt, and dates misread on tilted crops |
| 3 | blur: the decimal point recognised as `-` (`82,525-38`) |
| 1 | damage: a stained line turned 180° by the line classifier |

Detection, column reconstruction and the parsers were not involved.

**Fix** (`clients/universal/src/services/ocr/onnx/orientation.ts`, `pipeline.ts`, PIPELINE_VERSION 2; no new
model):
- The quarter turn and the skew are decided from the detected line boxes and the 0/180 classifier votes.
  - A confident page is turned once (exact for quarter turns, bilinear when it is also tilted) and detected
    again before recognition. The recogniser still runs once.
  - An uncertain page is not turned. It is flagged: `OcrPage.orientationUncertain`, `reread`, the warning
    `orientation_uncertain`, and finance-core caps its cells below the review line.
- Lines voted 180 are read both ways, and the more confident recogniser output is kept.

**Before/after, the shipped configuration** (`product-wasm`: onnxruntime-web, 1 thread). Before is
`results/raw/product-wasm.jsonl` (§11); after is `product-wasm@f3after`.

| Tier (docs) | amounts exact % | statement rows exact % | CER % | critical fields % |
| --- | --- | --- | --- | --- |
| clean (18) | 100.0 → 100.0 | 100.0 → 100.0 | 0.12 → 0.12 | 100.0 → 100.0 |
| multilingual (35) | 99.8 → 100.0 | 98.2 → 100.0 | 3.87 → 3.80 | 90.5 → 90.5 |
| degraded (54) | 99.2 → 99.4 | **66.0 → 97.9** | 21.04 → 5.64 | 92.2 → 98.7 |
| complex (14) | 100.0 → 100.0 | 100.0 → 100.0 | 0.19 → 0.15 | 97.2 → 100.0 |

| degraded sub-tier | rows before → after | amounts before → after | critical before → after |
| --- | --- | --- | --- |
| rot90 | 0.0 → 100.0 | 97.6 → 100.0 | 66.7 → 100.0 |
| rot180 | 0.0 → 100.0 | 100.0 → 100.0 | 94.4 → 100.0 |
| skew3 | 18.8 → 100.0 | 100.0 → 100.0 | 83.3 → 100.0 |
| damage | 93.8 → 100.0 | 100.0 → 100.0 | 88.9 → 88.9 |
| blur | 81.2 → 81.2 | 95.2 → 95.2 | 100.0 → 100.0 |
| jpeg, lowres, scan, crop, thermal | unchanged (100.0 or no rows) | unchanged (100.0) | unchanged |

No document got worse on any metric: per-document amounts, rows and fields were compared one by one, with 0
regressions. The multilingual gains come from the two-way reading of lines voted 180: ko-statement and
zh-Hant-statement each gained one row.

**Stress tier** (25 new documents, `gen/generate.py --catalogue f3` -> `fixtures-f3/`, 6.4 MB, deterministic; the
121-document catalogue is byte-identical). Before = the same build with `OCR_BENCH_ORIENT=0`.

| Sub-tier (docs) | rows before → after | amounts before → after | CER before → after | critical before → after |
| --- | --- | --- | --- | --- |
| all (25) | 1.8 → 100.0 | 99.0 → 100.0 | 35.94 → 8.82 | 85.3 → 100.0 |
| rot270 (5) | 0.0 → 100.0 | 97.1 → 100.0 | 57.38 → 17.08 | 73.3 → 100.0 |
| rot90, rot180 (1 + 1) | 0.0 → 100.0 | 100.0 → 100.0 | 80.6 / 73.0 → 30.6 / 37.7 | 66.7 / 100 → 100.0 |
| skew −4, −2, 5, 8 (2 + 1 + 2 + 1) | 0–12.5 → 100.0 | 95.2–100 → 100.0 | 23.9–57.7 → 0.0–0.19 | 66.7 → 100.0 |
| faded thermal, 22 % contrast (6) | no rows | 100.0 → 100.0 | 0.95 → 0.95 | 100.0 → 100.0 |
| faded thermal, 12 % contrast (6) | no rows | 100.0 → 100.0 | 0.80 → 0.80 | 100.0 → 100.0 |

- Every rotated page got the right quarter turn: 90 → 270, 180 → 180, 270 → 90, 19 of 19.
- The residual CER on rotated pages is a truth artefact. The generator's reading-order text for geometric
  degradations follows the rotated frame (for 180°: right to left, e.g. `20:24 Date: 10/28/2026`), while the
  engine now returns the upright order. Amounts, rows and fields are frame-independent and are all exact.
- Low-contrast thermal receipts down to 12 % ink contrast were already read exactly by PP-OCRv6 small. No
  contrast normalisation or binarisation was added: nothing to fix, and every extra image step is a risk for
  the other tiers.

**Cost.** Only turned or tilted pages pay. They get a second detection + classification and one resampling;
recognition runs once.
- Turned pages: median 6.2 s → 7.9 s on the stress tier (load 6–7).
- Upright pages: unchanged. The orientation decision is arithmetic on the boxes.
- Full run at load 10 → 7: 1,591 s for 121 documents, peak RSS 861 MB. The §11 run took 1,964 s at load 16 → 31,
  so the two are not comparable.

**Decisions on all 146 pages** (121 + 25; recorded with the native backend, 2 threads):
- 19 quarter turns, all correct.
- 12 deskews, all within 0.25° of the true tilt, from −3.9 to 8.0°. The 0.6° scans were left alone.
- 1 page reported uncertain and not turned: `ko-screen-card-dark`, a Korean page, which PP-OCRv6 does not support
  anyway. It goes to review.
- No upright page was turned.

**Still open:**
- blur: the decimal point is read as `-`. finance-core refuses such text as unreadable, so the row is
  reviewed, never re-parsed (`packages/finance-core/test/ocrQuality.test.ts`).
- Perspective, curl and real photos: NOT TESTED.
- Korean is unchanged. `korean_PP-OCRv5_mobile_rec` is 13.49 MB, Apache-2.0, already in the lab.
- The 6.8 MB `PP-LCNet_x1_0_doc_ori` page-orientation model (Apache-2.0) is not needed for these fixtures.

## 13. Reproduction, blurred decimal points, perspective and curled pages (Stage F Agent A, 2026-12-06)

Agent A (`claude-e5a1502e-a`). Handoff: `docs/handoff/ocr/agent-a-accuracy.md`. Summary JSON:
[results/a-accuracy.json](results/a-accuracy.json). **Synthetic documents only; not real-world accuracy.** Every run
is `product-wasm` (the shipped configuration: onnxruntime-web, 1 thread). Before/after and per-document regressions
come from `bench/compare.py` (a regression = a document with fewer exact amounts, statement rows or critical fields).

**A3, reproduction on main before any change (`@a3repro`, `@a3stress`).** Every §12 "after" number was reproduced
exactly: amounts 100.0 / 100.0 / 99.4 / 100.0, degraded statement rows 97.9 %, CER 0.12 / 3.80 / 5.64 / 0.15, critical
fields 100.0 / 90.5 / 98.7 / 100.0; stress tier rows 100 %, amounts 100 %, CER 8.82, critical 100 %. Against §11:
0 regressions, the same 16 improvements. 1,289 s for 121 documents at load 5.1 → 7.2 (1-minute), peak RSS 1,059 MB.

**A4, blurred decimal point** (`clients/universal/src/services/ocr/onnx/amountRecovery.ts`). Only a line read as an
amount with a hyphen for its decimal mark (`82,525-38`, `-43-20`) is a candidate. Its crop is re-read on 5 sharpened
views. A re-read is accepted only when at least 2 views agree on the same text, which must differ from the first reading only in that
hyphen becoming `.`/`,`, at confidence ≥ 0.9. No view may disagree. A recovery stays in review: confidence 0.85
(< LOW_CONFIDENCE 0.9), the original kept in `line.recovery`, warning `decimal_recovered`.

| (121 documents) | before (`@a3repro`) | after (`@a5after`) |
| --- | --- | --- |
| degraded statement rows | 97.9 % | **99.3 %** |
| degraded amounts | 99.4 % | 99.9 % |
| blur sub-tier rows / amounts | 81.2 / 95.2 % | 93.8 / 98.8 % |
| clean, multilingual, complex, other degraded sub-tiers | | unchanged |
| per-document regressions | | 0 |

- 3 of the 4 hyphen readings on `en-statement-blur` were recovered, all to the true value. `83,543-29` had one
  agreeing view, so it stays unreadable and reviewed. No other document had a candidate.
- Cost: recovery took 3.4 s of a 22.3 s page (recognition 14.9 s; 20 extra crops), load ≈ 20. Every other page
  pays a regex per line.
- Blur 1.8 and 2.6 (fixtures-a): unchanged. At 2.6 the German statement reads a decimal comma as the grouping point
  (`164.95`, `60.143.53`, 6 amounts). The pipeline has no locale, and the sharpened views read the same text. These are
  not candidates; finance-core refuses them as unreadable with a `,` decimal (test), so they are reviewed.

**A5, perspective and curled pages.** New tier `stressA` (`gen/generate.py --catalogue a --out fixtures-a`, 37 documents,
7.4 MB, deterministic; the main and f3 catalogues stay byte-identical). It has blur 1.8 and 2.6 (6 each), and 5 each of:
- `keystone`: the camera tilted up;
- `keystone-side`: the camera turned, so the line direction changes about 10° from top to bottom;
- `keystone-combo`;
- `curve`: a bow of 1.2 % of the width;
- `curveheavy`: a bow of 3 %.

Before the fix every amount on these pages was read exactly. What failed was the grouping into rows and the
total/merchant fields.

Fix (`orientation.ts` `decideFlattening` / `flattenImage`, after the quarter turn and deskew):
- The direction of the long lines is fitted as `c0 + cy·v + cx·u`.
- The page is acted on only when the variation is all of these:
  - at least 2°;
  - at least 4 standard errors (every clean page is below 3);
  - explained by the fit (residual ≤ 0.6°).
- Columns are then shifted so that the lines become horizontal, and the page is detected again (one refinement).
- The page is reported uncertain (review) and not flattened when either holds:
  - a bow measured only from long lines covering < 70 % of the text width;
  - a bend that remains after the refinement.

| stressA sub-tier (docs) | rows before → after | CER before → after | critical before → after |
| --- | --- | --- | --- |
| keystone-side (5) | 75.0 → **100.0** | 14.39 → 0.29 | 80.0 → 100.0 |
| curve (5) | 53.1 → 53.1 | 8.31 → 6.13 | 86.7 → 93.3 |
| curveheavy (5) | 3.1 → 3.1 | 22.44 → 18.42 | 73.3 → 86.7 |
| keystone, keystone-combo (5 + 5) | 96.9, 100.0 → unchanged | 0.22, 0.08 → unchanged | 100.0 → 100.0 |
| blur 1.8, blur 2.6 (6 + 6) | 100.0, 92.2 → unchanged | unchanged | 100.0 → 100.0 |
| all 37 | 79.2 → 81.9 | 5.87 → 3.36 | 91.9 → 97.3 |

- Amounts stay at 99.2 % (the 6 blur-2.6 comma misreads), with 0 per-document regressions.
- 12 pages were flattened: every keystone-side page (5), every curve and curveheavy receipt (6), and `en-statement-curve`.
- `en-statement-curveheavy` was reported uncertain (an extrapolated bow).
- No page of the main 121 or of the stress 25 was flattened. Both are unchanged, with 0 regressions; the only uncertain
  page is still `ko-screen-card-dark` (§12).
- Cost: only flattened pages pay one or two extra detection + classification passes and a warp of 16–311 ms.
  Detection time per page went from 1.1–5.5 s to 1.5–10.1 s; the median flattened page took 6.2 → 7.0 s (different loads:
  76 → 12 and 13 → 6). Other pages pay arithmetic on the boxes only.

**Still open (synthetic):**
- Curled statements whose long lines are only descriptions: `de-statement-curve` (1/16 rows) and
  `de-statement-curveheavy` (1/16) are neither flattened nor flagged, because their bend is not significant.
  `en-statement-curveheavy` (0/16) is flagged.
- The amounts on these pages are exact; the rows pair the wrong cells. Whether finance-core's balance check catches
  this on these pages is NOT TESTED.

**A6, Korean, lab only, not shipped (OD-4).** `OCR_BENCH_REC=korean_PP-OCRv5_rec_mobile` (product pipeline, node,
1 thread, 5 `ko-*` documents):
- CER 30.7 → 2.8 %.
- Critical fields 33.3 → 60.0 %; every remaining miss is the currency, because the dictionary has no `₩` and reads it as `W`.
- Amounts 100 → 98.7 %: one receipt total was dropped.
- Statement rows 100 %.

## 14. Latency, memory and CPU of the shipped engine (Stage F Agent C, 2026-12-06)

Agent C (`claude-e5a1502e-c`). Handoff: `docs/handoff/ocr/agent-c-performance.md`. Summary JSON:
[results/c-performance.json](results/c-performance.json). **Synthetic documents only.**

**Harness** (`runners/perf.ts`, `bench/perf.py`, commit 45162cc8). The runner drives the product Worker handler
(`workerCore.ts`) on the shipped runtime (`ortRuntime.ts`: onnxruntime-web 1.31.1 extern wasm, 1 thread, no proxy) in
Node 24. Only the platform parts differ from the app: models are read from disk instead of fetched from the app's
origin, and images are decoded by pngjs/jpeg-js instead of createImageBitmap (decode is reported separately, median
70 ms). Document set: 59 documents (24 receipts, 20 screenshots, 15 statements = 17 statement pages; clean,
multilingual and complex tiers). The set is cut into chunks of 4; for every chunk, round and arm a fresh process runs
load → a fixed probe page (`en-receipt-retail-1`, the "first page") → the chunk ("warm pages"); the arm order rotates
chunk by chunk, so load hits every arm alike. The load average is recorded before and after every process; RSS is
sampled every 50 ms.

**Machine.** Apple M4, 10 cores, 24 GB, shared with several other sessions. The 1-minute load average during the runs
ranged from 6 to 75 (median 15), so absolute times are inflated against a quiet machine (a smoke run at load 3.7 read
the probe receipt in 2.3 s and a warm receipt in 2.5 s). Compare arms only through the paired ratios.

**C2 baseline: shipped configuration before C1 (floor 320), A/A** (`perf@c2-baseline`, 2 rounds × 15 chunks × 2 identical arms = 60
processes, 0 failures). The two identical arms agree within 3 % per document type (paired median ratio 1.011 / 0.969 /
0.985), which is the noise floor of this method at this load.

| (arm A, 30 processes) | median | P95 |
| --- | ---: | ---: |
| cold: process start → models ready | 688 ms | 852 ms |
| model load (det / cls / rec sessions) | 325 / 104 / 113 ms | |
| first page (probe receipt, right after the load) | 5.9 s | 7.0 s |
| warm receipt (48 pages) | 5.3 s | 7.2 s |
| warm screenshot (40) | 7.0 s | 9.5 s |
| warm statement page (34) | 15.1 s | 22.2 s |

- Where a warm page goes (medians, receipt / screenshot / statement): detection 1.0 / 1.6 / 2.6 s, recognition
  3.9 / 5.0 / 11.6 s, classifier 0.1–0.3 s, boxes and pre-processing < 0.2 s. **Recognition is about 75 % of a page.**
- No large first-page penalty beyond the load: the probe receipt right after the load (5.2–5.9 s median in the two arms) is in the range of a warm receipt.
- Memory (process RSS, sampled): 362 MB once the three sessions are loaded; peak 660 MB median per process and
  1,035 MB maximum (a 2481 × 3508 mixed PDF page). CPU time / wall time on warm pages 0.88–0.92 (one thread, preempted
  by the load).
- The Worker is already persistent (onnxEngine.ts): one Worker loads the models once and keeps them across pages and
  documents until 30 s without work; cancelling or a timeout terminates it. `test/ocrOnnx/largeDocument.test.ts`
  (fa26a6a9) checks this on a 50-page statement (the policy maximum), including a cancellation on page 20.

**Memory over a 50-page statement** (`perf@c2-soak50`, one Worker handler, 50 statement pages in a row, load 8.8):
RSS after each page stayed between 262 and 874 MB with no upward trend (first ten pages 262–698 MB, last ten
512–874 MB); peak 932 MB; ArrayBuffers 133–275 MB. No leak across pages. The 50-page policy maximum is bounded by
the per-page peak, not by the page count.

**C1, recognition padding floor 320 → 240 px** (commit 6fe641ca, PIPELINE_VERSION 4). Short crops (amounts, dates)
were padded to 320 px, and recognition, about 75 % of a page, costs in proportion to the padded width.

| floor (node, 1 thread, 121 docs) | per-document regressions | recognition median receipt / screen / statement |
| --- | --- | --- |
| 320 (shipped before) | | 2.24 / 3.24 / 7.24 s (load ≈ 30) |
| 240 | **0** | 1.99 / 2.48 / 4.90 s |
| 160 | 3 (decimal point lost on short amounts: `-224-53`, `-554·35`) | 1.59 / 1.88 / 3.43 s |
| 0 (no floor) | 4 | 1.61 / 1.90 / 3.77 s |

(The node runs were not paired; their loads differed. Only the regressions column counts from them.)

- Accuracy, shipped configuration (product-wasm with floor 240, `bench/compare.py`): 0 per-document regressions and
  0 improvements on the main 121 (`@a5after` → `@c240`), the stress 25 (`@a5stress` → `@c240stress`) and stressA 37
  (`@a5A` → `@c240A`). Every tier total is unchanged; the en-statement-blur recovery still recovers 3 of 4 hyphens.
  The working-tree build was checked to give the same text as the lab knob on 4 documents.
- Latency, paired (`perf@c1-rec240b`: a bundle pinned to the previous commit vs the new code, 2 rounds, 60 processes,
  load 2.7–21, median 6): warm pages **×0.882** receipts (41/48 pages faster), ×0.882 screenshots (31/40), ×0.879
  statement pages (29/34). Medians before → after: receipt 4.12 → 3.77 s (P95 5.59 → 5.27), screenshot 4.78 → 4.29 s
  (7.00 → 5.98), statement page 9.42 → 8.82 s (15.67 → 12.46). Cold start (≈0.5 s) and memory unchanged
  (RSS loaded 365 MB, peak 776–798 MB median).

**Before/after on a quiet machine** (`perf@c1-quiet`, paired, 1 round, 30 processes, load 1.8–2.5, 0 failures): every
one of the 61 warm pages was faster with floor 240.

| shipped wasm, 1 thread | before (floor 320) median / P95 | after (floor 240) median / P95 | paired ratio |
| --- | --- | --- | --- |
| cold: process start → models ready | 258 / 279 ms | 253 / 274 ms | |
| cold start → first result (probe receipt) | 2.31 s | 2.17 s | |
| first page after the load | 2.04 / 2.07 s | 1.91 / 1.93 s | |
| warm receipt (24) | 2.12 / 2.42 s | **1.92 / 2.23 s** | ×0.925 (24/24 faster) |
| warm screenshot (20) | 2.57 / 2.90 s | 2.35 / 2.60 s | ×0.909 (20/20) |
| warm statement page (17) | 5.34 / 5.84 s | 4.67 / 5.12 s | ×0.874 (17/17) |
| RSS loaded / peak median / peak max | 367 / 809 / 1,128 MB | 364 / 835 / 1,040 MB | |

The ~2 s warm receipt target is met on a quiet machine (median 1.92 s, P95 2.23 s); under the shared load of the
other runs (median load 6–15) the same receipt takes 3.8–5.3 s.

**Tried and not shipped.**
- Recognition batch size (`perf@c1-batch`, floor 240, 1 round, load 4–23): 12 instead of 6 gave ×1.00–1.03 (no gain);
  2 gave ×0.94 / ×0.92 / ×0.99 (receipt / screenshot / statement). A smaller batch changes the padding of each
  crop, so it needs the full accuracy check; not done in this cycle (candidate for the next one).
- Prewarming the Worker when the OCR UI opens: not done. The load is 0.25–0.7 s and the first page is not slower than
  a warm one, so prewarming saves under a second, but it would hold ~365 MB every time the OCR UI opens without being
  used. The Worker already persists across pages and documents for 30 s.
- Copies and allocations (rgbaToBgr, crops, flattening, recovery): pre-processing + boxes + classifier are < 0.5 s of a
  page; flattening and recovery only run on the few pages that need them (§13). No measurable win to take.

**Native onnxruntime (desktop): assessment only, nothing built.** `runners/perf.ts` can swap the runtime for
onnxruntime-node 1.31.1 (native CPU EP, lab only, `OCR_PERF_BACKEND=node`), same pipeline. Paired, quiet machine
(`perf@c-native`, load 2.0–2.5, 9 documents, 1 round; small sample):

| runtime | cold ready | warm receipt / screenshot / statement | paired ratio vs wasm | peak RSS |
| --- | ---: | --- | --- | ---: |
| wasm, 1 thread (shipped, floor 240) | 254 ms | 1.78 / 2.45 / 4.79 s | | 1,016 MB |
| native, 1 thread | 115 ms | 0.89 / 1.23 / 2.47 s | ×0.51 | 1,267 MB |
| native, 3 threads | 109 ms | 0.41 / 0.56 / 1.10 s | ×0.24 | 1,342 MB |

A native engine in the Tauri shell (the `ort` crate behind a command) would make desktop OCR 2× faster on one thread
and about 4× on three, at ~25 % more peak memory, but it needs a Rust dependency with its own native library (onnxruntime-node 1.31.1 ships a 44 MB macOS arm64 directory)
per platform, a new IPC path for pixels and results, and its own security review (OCR then runs in the app process,
not in a Worker that can be terminated). The Web keeps wasm either way. Recommendation: worth a separate,
owner-approved task; not needed for the ~2 s receipt target on a quiet machine.

## 15. Follow-up: curled statements measured from their rows, recognition batch 2 (Stage F Agent A2, 2026-12-06)

Agent A2 (`claude-e5a1502e-a2`). Handoff: `docs/handoff/ocr/agent-a2-followup.md`. Summary JSON:
[results/a2-followup.json](results/a2-followup.json). **Synthetic documents only; not real-world accuracy.** Every
accuracy run is `product-wasm` (shipped configuration), compared with `bench/compare.py` against the latest runs
(`@c240`, `@c240stress`, `@c240A`, §14).

**A8, curled statements whose long lines are only descriptions** (`orientation.ts` `rowPairSamples`, `decideFlattening`;
PIPELINE_VERSION 5). Cause, measured on the dumped boxes: on `de-statement-curve` all long lines are descriptions in
one band on the left (u ≈ −0.3…−0.1). Their median angle (+1.4°) was taken for skew and the page was deskewed by it;
afterwards the long lines looked straight, so no bend was significant and the right-hand columns (amounts, balance)
stayed displaced by up to a row. Fix: when the long lines alone do not decide (no significant bend, or a bow they
cover less than 70 % of), the boxes of one printed row measure the direction between their centres:
- a box is paired with its nearest right neighbour of similar thickness (≥ 0.7) that overlaps it vertically by at
  least half, with centres ≥ 3 thicknesses apart and a gap < 40 % of the page width;
- the pair angles join the long lines in the same weighted fit (`c0 + cy·v + cx·u`, 4 standard errors, ≥ 2°);
- samples further than max(1.5°, 2.5 residuals) from the first fit are dropped once. More than 25 % of the weight
  dropped, or a residual > 0.6°, means rows that no smooth bend lines up: the page is **uncertain** (review), not
  flattened.
- Pages the long lines already decide (flattened or uncertain) are unchanged.

| stressA (docs) | rows `@c240A` → `@a2A` | CER | critical fields | page decision |
| --- | --- | --- | --- | --- |
| curve (5) | 53.1 → **100.0** | 6.21 → 0.11 | 93.3 → 100.0 | `de-statement-curve` now flattened (cx −4.3°, c0 −1.3°) |
| curveheavy (5) | 3.1 → 3.1 | 18.42 → 18.42 | 86.7 → 86.7 | `de-statement-curveheavy` now **uncertain** (was neither) |
| all 37 | 81.9 → 87.2 | 3.35 → 2.61 | 97.3 → 98.2 | amounts 99.2 → 99.2 |

- `de-statement-curve`: 1/16 → 16/16 rows, CER 18.2 → 0.11 %, 34/34 amounts.
- `de-statement-curveheavy`: its row pairs disagree (the bow moves the right-hand columns by more than half a row,
  so nearest-overlap pairs join neighbouring rows); it is now flagged, rows still 0/16. `en-statement-curveheavy` stays
  flagged (extrapolated bow). Recall on these two heavy pages remains open (see the handoff).
- Per-document regressions: **0** on stressA 37, main 121 (`@c240` → `@a2main`) and stress 25 (`@c240stress` →
  `@a2stress`). Main 121 and stress 25 are identical in every tier; no page of either was newly flattened or flagged
  (the only uncertain page is still `ko-screen-card-dark`).
- Offline check of the decision on the boxes of all 184 page images (main + f3 + fixtures-a, node backend): only the
  two de-statement curl pages changed.
- Cost: every page now pairs its boxes (arithmetic on the boxes, O(n²), well under a millisecond for ~100 boxes); only
  `de-statement-curve` pays the flattening (one warp, 52 ms, and one more detection + classification pass, ≈ 0.9 s at
  load ≈ 3–4).
- The engine output of the two pages in `clients/universal/test/ocr-fixtures/curved-statements.json` changes;
  regenerated with pipeline 5 in `results/a2-curved-statements.v5.json` (the fixture and its test are lead-owned). On
  it the safety assertion holds (no wrong row valid, before or after the person answers); the test's first assertion
  (`draft.needs.length > 0`) no longer holds for `de-statement-curve`, because the page now reads correctly and the
  draft asks nothing; its 17 draft rows are all `rejected` (none `valid`), so nothing is committed silently.

**C4, recognition batch 2 instead of 6: measured, NOT shipped.** Candidate = the A8 pipeline with `REC_BATCH = 2` for
recognition only (the classifier keeps 6; its crops are padded to a fixed width, so its batch cannot change results).
A smaller batch pads each crop only to the wider of 2 crops instead of 6, which changes the recogniser's input.

- Accuracy (product-wasm, A8 pipeline `@a2A`/`@a2main`/`@a2stress` → batch 2 `@a2b2A`/`@a2b2main`/`@a2b2stress`):
  **0 per-document regressions**, 0 improvements on 37 / 121 / 25. Text changed slightly (CER stressA 2.61 → 2.59,
  clean 0.12 → 0.11, degraded 5.63 → 5.59); every amount, row and critical field is the same; the blurred-decimal
  recoveries are the same; nothing newly flattened or flagged.
- Latency, paired (`perf@a2-c4-batch2`: arm b6 = A8 pipeline, arm b2 = the candidate, 2 rounds × 15 chunks × 2 arms
  = 60 processes, arm order rotated, 0 failures, load 2.3–6.2, median 2.8):

| warm pages | batch 6 median / P95 | batch 2 median / P95 | paired ratio (pages faster) |
| --- | --- | --- | --- |
| receipt (48) | 2.22 / 2.90 s | 2.16 / 2.74 s | ×0.955 (32/48) |
| screenshot (40) | 2.74 / 3.35 s | 2.61 / 3.39 s | ×0.993 (20/40) |
| statement page (34) | 5.67 / 7.12 s | 5.44 / 7.22 s | ×0.976 (21/34) |
| recognition stage median (receipt / screen / statement) | 1.66 / 1.89 / 4.16 s | 1.56 / 1.76 / 4.06 s | |
| cold ready, first page | 309 ms, 2.35 s | 299 ms, 2.25 s | |
| peak RSS median / max | 792 / 1,044 MB | 836 / 1,095 MB | |

- Decision: only receipts gain beyond the ±3 % A/A noise floor (§14), and only by 4.5 % with a third of the pages
  slower; screenshots (half the pages faster) and statement pages are inside the noise; peak memory is ~45 MB higher.
  That is not a real speedup by this program's rule, so `REC_BATCH` stays 6 (Agent C's screen, ×0.92–0.99 at load
  4–23, was not confirmed on a quieter machine). Recognition is still ~75 % of a page; the remaining levers are the
  native runtime (§14, OD-8) and more recognition Workers (lead-owned protocol).
