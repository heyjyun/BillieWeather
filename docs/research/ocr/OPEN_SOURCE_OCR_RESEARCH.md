# Open-source OCR research

Agent 2 (`claude-fc3986bc-a2`), 2026-12-01/02. Companion documents:
[CANDIDATE_SHORTLIST.md](CANDIDATE_SHORTLIST.md), [LICENSING_MATRIX.md](LICENSING_MATRIX.md),
[DEPLOYMENT_MATRIX.md](DEPLOYMENT_MATRIX.md).

Method: primary sources only. Versions and dates come from the GitHub releases API, PyPI, npm,
crates.io, Maven Central and the Hugging Face model API on the review date; architecture facts come
from the projects' own documentation and source files; model sizes come from the Hugging Face file
listing (`?blobs=true`). Nothing was installed or executed, and no model weights were downloaded.
The only content fetched beyond documentation was four `inference.yml` text files (the PP-OCR
character dictionaries) to check which characters each recogniser can emit. Accuracy and speed
figures quoted below are **the vendors' own numbers on their own benchmarks**, not ours; Agent 3
owns measurement.

## 1. What BillieWeather has today (the fit target)

Read from the repository at `main` 0f86870:

- Contract: `packages/finance-core/src/universal/ocr.ts`. An engine returns pages of **lines with
  words**, each an axis-aligned box `{x, y, width, height}` in upright-page pixels plus a 0..1
  confidence or `null`; a page-level `rotation` (0/90/180/270); per-page errors; an `unsupported`
  list; and optional `scriptVariants` for zh-Hans/zh-Hant. Engines must be `location: "device"`.
- Selection: `clients/universal/src/services/ocrEngine.ts` picks one engine at start-up: Apple
  Vision (macOS desktop via `src-tauri/src/ocr.rs`, iOS via the `billie-ocr` plugin), ML Kit v2
  (Android, bundled Chinese model, unverified), Tesseract.js 7.0.0 WASM everywhere else and as the
  Vision fallback.
- macOS Vision runs in a supervised child process (`src-tauri/src/ocr/vision_process.rs`): 18 s
  deadline, 20 s self-limit, cancel by job id, one-time model preparation (`preparation.rs`, 34–54 s
  measured once per bundle id and OS build).
- Tesseract adapter (`src/services/ocr/tesseractEngine.ts`): all assets served from the app origin
  (refuses CDN fallback), 60 s load limit, 90 s page limit, worker terminated on cancel/timeout,
  quarter-turn probe by re-reading rotated images, and **two passes per page** (eng+chi_sim, then
  eng+chi_tra) because loading both Chinese models makes Tesseract mix scripts.
- PDFs (`src/services/ocr/pdfRaster.ts`): pdf.js text layer first; only pages with fewer than 8
  non-space characters are rendered (about 300 dpi, max 24 MP) and sent to OCR.
- Languages in contract today: `en`, `zh-Hans`, `zh-Hant`. Program scope adds es, ja, ko, fr, de.

Implications for a new engine: it must produce text lines with boxes and confidences, accept
language hints, be cancellable, run off the UI thread, and never fetch anything at run time.

## 2. Project-by-project study

### 2.1 PaddleOCR (PP-OCRv6, PP-OCRv5, PP-StructureV3, PaddleOCR-VL)

| Item | Finding |
| --- | --- |
| Current release | PaddleOCR **v3.7.0, 2026-06-11** ("Release PP-OCRv6"). Previous: v3.6.0 2026-05-28 (PaddleOCR-VL-1.6), v3.5.0 2026-04-21 (Transformers backend, official browser SDK PaddleOCR.js), v3.4.0 2026-01-29 (PaddleOCR-VL-1.5). Repository pushed 2026-09-16. |
| Licence | Code Apache-2.0; every model card checked Apache-2.0 (see licensing matrix). |
| Detection | DB (Differentiable Binarization) family. v6: PPLCNetV4 backbone (MetaFormer-style, re-parameterised depthwise convs), RepLKFPN neck (7×7 dilated re-param depthwise), DiceBCE loss; outputs a probability map that is binarised and **unclipped** into quadrilaterals/polygons (`unclip_ratio` ≈ 1.5–1.6). Source: `docs/version3.x/algorithm/PP-OCRv6/PP-OCRv6.en.md`. |
| Recognition | v6: PPLCNetV4 with asymmetric stride (height-only downsampling) → EncoderWithLightSVTR (1×7 depthwise + 1–2 transformer layers) → **CTC head at inference** (NRTR head used only for training). Input height 48, width variable (RapidOCR default `rec_img_shape: [3, 48, 320]`, batches of 6). CTC means no autoregressive decoding, hence no language-model hallucination; it also means characters outside the dictionary can never be produced. |
| Orientation | Two optional classifiers: document orientation `PP-LCNet_x1_0_doc_ori` (0/90/180/270, 6.8 MB ONNX, 99.06 % top-1 on vendor set) and text-line orientation `PP-LCNet_x0_25_textline_ori` (0/180, 1.0 MB ONNX, 98.85 %) or `_x1_0_` (6.5 MB, 99.42 %). Optional page unwarping `UVDoc`. |
| Boxes | Quadrilateral per text line (4 points); word/character boxes are derived from CTC time-step positions (`return_word_box` in RapidOCR/PaddleX). |
| Reading order | Lines sorted top-to-bottom then left-to-right with a y-tolerance (`sorted_boxes`); no semantic reading order in the basic pipeline. PP-StructureV3 / PaddleOCR-VL add layout and reading order. |
| Tables/layout | PP-StructureV3: layout detection (`PP-DocLayout_plus-L`, 129 MB), table classification, table structure (`SLANeXt_wired` 365 MB, `SLANet_plus`), cell detection (RT-DETR-L). Far too large to bundle for a finance app. |
| Language model selection | **v6 small/medium: one model** for Simplified Chinese, Traditional Chinese, English, Japanese and 46 Latin languages (German, Spanish, French included in RapidOCR's route table `ppocrv6_langs`). **v6 tiny: 49 languages, no Japanese**. Korean, Cyrillic, Arabic, Devanagari, Thai, Greek, Tamil, Telugu remain separate **PP-OCRv5 mobile** recognisers (`korean_PP-OCRv5_mobile_rec`, 13.4 MB ONNX). |
| Dictionary (checked) | v6 small: 18,708 entries, contains `$ € £ ¥ ￥ ₩ ¢`, `- − －`, `( ) , . %`, `円 元 圓`, Latin diacritics (ß ñ é ç ü), 180 kana, **zero Hangul syllables**. v6 tiny: 6,904 entries, **no kana, no `円`, no `圓`**. `korean_PP-OCRv5_mobile_rec`: 11,945 entries with all 11,172 Hangul syllables but **no `₩`, `￥`, `－` (fullwidth minus), `円`, `元`**. Consequence: on a Korean statement the Korean model cannot output the won sign; the currency must come from context (language/locale, "원") or from a second pass with the v6 model on the amount region. |
| Sizes (ONNX, official) | v6 tiny det 1.8 MB + rec 4.5 MB; v6 small det 9.9 MB + rec 21.2 MB; v6 medium det 62.0 MB + rec 76.6 MB; v5 mobile det 4.7 MB (Paddle) + rec 16.5 MB; v5 server rec 84 MB. Parameters: tiny 1.5 M, small 5.2 M (rec), medium 34.5 M. |
| Vendor accuracy | In-house 16-category benchmark: detection Hmean tiny 80.6 / small 84.1 / medium 86.2 / v5 server 81.6 / v5 mobile 75.2. Recognition weighted accuracy tiny 73.5 / small 81.3 / medium 83.2 / v5 server 78.1 / v5 mobile 73.7; Print-EN small 93.3, Print-CN small 90.5, Screen small 79.7, Card small 86.9. The doc warns v6 metrics come from a different set than v5/v4 module tables. |
| Vendor speed (s/image, end to end, 200 images) | Apple M4 + ONNX Runtime: tiny 0.35, small 1.29, medium 5.55, v5 mobile 1.10, v4 mobile 1.02. Intel Xeon 8350C + ORT: tiny 0.22, small 0.61, medium 3.31. |
| Quantisation | Not shipped by PaddlePaddle for v6 ONNX (FP32 files). INT8 would be our own modification. |
| ONNX | Official `PaddlePaddle/*_onnx` Hugging Face repositories (37 of them, including all v6 det/rec, v5 multilingual rec, orientation, layout, table models). Otherwise `paddlex --paddle2onnx` (Paddle2ONNX 2.1.0, 2026-01-12). |
| Browser | Official **PaddleOCR.js** `@paddleocr/paddleocr-js` 0.4.2 (2026-06-11, Apache-2.0): ONNX Runtime Web + OpenCV.js (`@techstark/opencv-js`) + `clipper-lib`; main-thread or dedicated-worker mode (`init/predict/dispose`); forces ORT's own proxy worker off in worker mode to avoid nested workers; "the SDK falls back to a CDN URL pinned to the ORT version" when `wasmPaths` is unset in worker mode; models fetched as uncompressed ustar `.tar` archives from URLs; app must set COOP/COEP for threaded WASM/WebGPU. Documented model names are PP-OCRv5; v6 support in the JS SDK is **UNVERIFIED**. |
| Mobile | Legacy Paddle-Lite Android/iOS demos in `deploy/`; not relevant if we use ONNX Runtime. |
| PaddleOCR-VL 1.6 | 0.9 B-parameter VLM, 1.93 GB repository, Apache-2.0. Strong document parsing (OmniDocBench v1.6 96.33 % per release note) but generative; far too heavy and slow for on-device CPU, and generative decoding can "correct" digits. Rejected for the app. |

### 2.2 RapidOCR

| Item | Finding |
| --- | --- |
| Current release | **v3.10.0, 2026-10-08** (multilingual model routing in YAML, licensing metadata `MODEL_LICENSES.md`, in-memory image buffers). v3.9.0 (2026-06-23) made PP-OCRv6 small det+rec the defaults (wheel 15 → 29 MB). v3.9.1 added Paddle, PyTorch and MNN backends for v6. |
| What it is | A packaging of PaddleOCR models and pipeline for ONNX Runtime, OpenVINO, Paddle, PyTorch, MNN, TensorRT. Python package (`rapidocr`), plus C++, JVM, .NET, Android, iOS and web demo directories in the repository. |
| Pipeline (from `python/rapidocr/main.py`, `config.yaml`) | `preprocess_img` (resize within `min_side_len 30` / `max_side_len 2000`) → det (`limit_side_len 736`, `limit_type min`, `thresh 0.3`, `box_thresh 0.5`, `unclip_ratio 1.6`, dilation on) → crop with `get_rotate_crop_image` → **cls** (`ch_ppocr_mobile_v2.0_cls`, 0/180, threshold 0.9, batch 6) → **rec** (48×320, batch 6) → map boxes back → optional word boxes from CTC positions (`calc_word_boxes`, aware of 180° flips) → filter by `text_score 0.5`. `use_vertical_padding` pads very short/narrow crops (`width_height_ratio 8`). |
| ONNX Runtime settings | `enable_cpu_mem_arena: false` by default, `ORT_ENABLE_ALL` graph optimisation, log severity 4, threads −1 (ORT default). CoreML EP config uses `MLProgram`, `RequireStaticInputShapes 0`, a model cache directory. |
| Model registry | `default_models.yaml` (1,593 lines): per engine/version/size URL on ModelScope plus **SHA-256**. Route table maps language codes to model keys; `ko` → `korean_PP-OCRv5_rec_mobile`. |
| Licence | Code Apache-2.0; models Apache-2.0 per `python/MODEL_LICENSES.md` (quoted in the licensing matrix); dictionaries and fonts explicitly excluded from that declaration. |
| Use for us | Benchmark harness (Agent 3) and reference implementation of pre/post-processing. Not a runtime dependency (Python). |

### 2.3 Tesseract (engine) and Tesseract.js

| Item | Finding |
| --- | --- |
| Tesseract | **5.5.5, 2026-11-26** ("fixes nine security advisories and many crashes, endless loops and timeouts with crafted images or model files"); 5.5.4 2026-10-28 fixed 17 advisories. Apache-2.0. |
| Tesseract.js | **7.0.0, 2025-12-15** (new `relaxedsimd` build, "reduces runtimes by ~15-35%"); `tesseract.js-core` 7.0.0. Repository last pushed 2026-05-17. The app pins 7.0.0. **Which Tesseract version the 7.0.0 core is built from, and whether the 5.5.3–5.5.5 security fixes are in it, is UNVERIFIED**; inputs here are user-supplied images, so this matters. |
| Architecture | Page layout analysis (Leptonica-based, classical) → LSTM line recogniser (`OEM.LSTM_ONLY` in our adapter) with per-language traineddata. Orientation/script detection needs `osd.traineddata` (not shipped in the app; we use a rotation probe). |
| Boxes / order | Block → paragraph → line → word with bboxes and confidences; reading order from layout analysis. |
| Multilingual | One model per language/script; combining models (`eng+chi_sim`) works but mixing two Chinese variants confuses it, as our adapter documents. |
| Models | `tessdata_fast` (integer, smaller), `tessdata_best` (float, larger), `tessdata` (legacy + LSTM). Last data release 4.1.0 (2021). npm `@tesseract.js-data/*` 1.0.0 packages: eng 13.9 MB, chi_sim 21.9 MB, jpn 18.2 MB, kor 8.5 MB, spa 10.5 MB unpacked. |
| Worker / cancellation | Runs in a Web Worker; no cooperative cancellation — the adapter terminates the worker. Memory leak fixed in v6.0.0. |
| Role for us | Keep as universal last resort. Weak on low-contrast screenshots, coloured backgrounds and small CJK text compared with DB+CTC models (common knowledge, to be confirmed by Agent 3). |

### 2.4 docTR / OnnxTR

| Item | Finding |
| --- | --- |
| Versions | python-doctr **1.2.0, 2026-11-24** (PyTorch ≥ 2.11 only); OnnxTR **0.10.0, 2026-11-23** (ONNX Runtime port, no PyTorch). Apache-2.0. |
| Architecture | Detection: DBNet (`db_resnet50`, `db_mobilenet_v3_large`), LinkNet, FAST. Recognition: CRNN, SAR, MASTER, ViTSTR, PARSeq, VIPTR. Page/crop orientation classifiers (`assume_straight_pages`, `straighten_pages`). KIE predictor. |
| Multilingual | Vocabularies exist for Japanese, Korean, Simplified Chinese and a `multilingual` set (`doctr/datasets/vocabs.py`), but the **pretrained** recognisers point to `VOCABS["french"]` (e.g. `crnn_vgg16_bn`), i.e. Latin. An OnnxTR "parseq-multilingual-v1" exists for Latin-family languages. No pretrained CJK recogniser from Mindee was found. |
| Good ideas | OnnxTR's `page_chunk_size` (process a lazy page source in chunks so memory does not grow with page count), 8-bit model variants, per-stage batch sizes (`det_bs=2`, `reco_bs=512`), `--on_error skip` per page. |
| Verdict | Not shippable for our language set; patterns adopted. |

### 2.5 EasyOCR

| Item | Finding |
| --- | --- |
| Version | **1.7.2, 2024-09-24**; repository still receives commits (2026-11-13) but no release in over two years. |
| Architecture | Detection: CRAFT (`craft_mlt_25k.pth`) or DBNet18/50. Recognition: CRNN-style (VGG/ResNet + BiLSTM + CTC), one model per script group (`latin_g2`, `zh_sim_g2`, `japanese_g2`, `korean_g2`, …); Chinese/Japanese/Korean can each be combined only with English. |
| Runtime | PyTorch + torchvision + scikit-image + OpenCV. No maintained ONNX export path. |
| Verdict | Rejected (see licensing for weight terms). |

### 2.6 Surya (Datalab)

| Item | Finding |
| --- | --- |
| Version | surya-ocr **0.24.0, 2026-11-13** ("Surya 2.5"). |
| Architecture | Now "runs layout, OCR, and table recognition through a single VLM"; the Python package "auto-spawns the inference server on first use, using `vllm` (NVIDIA GPU) or `llama.cpp` (CPU / Apple Silicon)". Outputs blocks with polygon, bbox, reading order, HTML tables. Hugging Face repository `datalab-to/surya-ocr-2.5` ≈ 1.4 GB. |
| Licence | Code Apache-2.0, weights modified OpenRAIL-M with $5M thresholds, competitor exclusion and share-alike on output. |
| Verdict | Rejected on licence and on weight. Datalab's newer CPU-first **Indra OCR 1.2.0** (ONNX, ~76 MB incl. n-gram LMs, `datalab-openrail-m` licence, "free for research, personal use, and qualifying startups below the $5M threshold") is rejected for the same licence reason. |

### 2.7 OCRmyPDF

| Item | Finding |
| --- | --- |
| Version | **17.14.2, 2026-11-16**, MPL-2.0. |
| What it does | Adds an invisible text layer to PDFs: decide per page whether OCR is needed (skip/force/redo text), rasterise, optional deskew/clean (`unpaper`), OCR (Tesseract or plugins: AppleOCR, EasyOCR, PaddleOCR), render a hOCR/sandwich text layer, optimise (JBIG2, pngquant), PDF/A via Ghostscript. Parallel per page. |
| Runtime | Python + pikepdf (MPL-2.0) + pypdfium2 + pdfminer.six + **Ghostscript** (AGPL-3.0) + Tesseract. |
| Verdict | Not a component. The useful idea is its page-level policy (text layer first, OCR only pages that need it, never trust a PDF's existing OCR layer blindly), which our `pdfRaster.ts` already follows. |

### 2.8 ONNX Runtime (native, mobile, web) and Rust bindings

| Item | Finding |
| --- | --- |
| Versions | Native/Python **1.32.0, 2026-11-13** (PyPI); Android AAR `onnxruntime-android` **1.32.0** (Maven, 59.3 MB AAR containing all ABIs); `onnxruntime-web` **1.31.1, 2026-10-26**. MIT (registry metadata; the `microsoft/onnxruntime` GitHub repository answered 404 from this environment on both days, so release notes were not read). |
| Package sizes (as published) | Python wheels (library + bindings): macOS arm64 22.5 MB, Linux x64 27.8 MB, Linux arm64 23.2 MB, Windows x64 16.7 MB, Windows arm64 16.0 MB (compressed). Web: `ort-wasm-simd-threaded.wasm` 14.9 MB (CPU only), `.jsep.wasm` 29.5 MB (WebGPU/WebNN via JSEP), `.asyncify.wasm` 28.8 MB, `.jspi.wasm` 17.9 MB; JS glue 2.7 MB unminified. These are upper bounds; a minimal/reduced-operator build is much smaller (UNVERIFIED for our model set). |
| Execution providers | CPU (default, MLAS), XNNPACK, CoreML (Apple), DirectML (Windows), NNAPI (Android, deprecated upstream in favour of QNN/XNNPACK — **UNVERIFIED**), WebGPU/WebNN/WASM (web). |
| Web specifics (onnxruntime.ai docs) | WebGPU EP: Chrome/Edge on Windows, Android, macOS; not Safari/iOS/Firefox in the support table. WebGL "in maintenance mode". WebNN needs a browser flag. Multi-threading only "when the browser supports WebAssembly multi-threading and `crossOriginIsolated` mode is enabled"; default threads = min(hardwareConcurrency/2, 4). `wasmPaths` binaries must come from the same build as the JS. "The proxy worker cannot work with WebGPU EP" and "cannot work in a Content Security Policy (CSP) restricted environment". |
| `ort` crate | **2.0.0-rc.15, 2026-10-19**, MIT OR Apache-2.0, binds ONNX Runtime 1.31. Prebuilt binaries (`download-binaries`) for Windows x64/arm64, macOS arm64, Linux x64/arm64, iOS arm64, Android arm64/x64, web. Notes from `docs/core/platform.tsx`: Windows prebuilts "require a recent version of Windows 11 and Visual Studio 2022 (≥ 17.14)"; Linux prebuilts "require glibc ≥ 2.39 & libstdc++ ≥ 13.2 (Ubuntu ≥ 24.04, Debian ≥ 13)"; macOS ≥ 13.4; iOS ≥ 15.1; Android ≥ API 24. **macOS x86_64 has no prebuilt** (supported only by building ONNX Runtime). Linking: static preferred ("avoids many issues"), or `load-dynamic` with `ort::init_from(path)` so the app "will not just completely fail to start if the binary couldn't be found". Alternative backends: `ort-tract` 0.5.0 (pure Rust, tract 0.23), `ort-candle` 0.6.0, `ort-web` (bridges to ONNX Runtime Web; only async `run_async`). |
| Rust OCR pipelines on `ort` | **`oar-ocr` 0.11.1 (2026-12-01)**, Apache-2.0: PP-OCRv6 presets (`OAROCRBuilder::pp_ocrv6(PpOcrV6Size::Small)`), document and text-line orientation, word boxes (`return_word_box`), models from memory (`include_bytes!`), dictionary from string, `OrtSessionConfig` (CPU default; CoreML/DirectML features), optional `auto-download` from ModelScope (must stay off), default feature `download-binaries`. 217 stars, single main maintainer: a good reference or vendored dependency, but bus-factor risk. `paddle-ocr-rs` 0.6.1 (2025-08, v4/v5 era). `ocr-rs` 2.4.1 uses MNN instead of ORT. |
| Verdict | Recommended runtime. |

### 2.9 OpenCV and OpenCV.js

OpenCV **5.1.0, 2026-11-06**, Apache-2.0; `@techstark/opencv-js` 5.0.0-release.1 (14.7 MB unpacked).
PP-OCR post-processing needs: contour finding on the binarised map, minimum-area rectangle,
polygon offset (Clipper), perspective crop. In Rust these are available without OpenCV (`imageproc`
contours, `geo`/`clipper2` offsetting, a 4-point perspective warp is ~50 lines); `oar-ocr` already
does this without OpenCV. In the browser, PaddleOCR.js pulls in OpenCV.js; writing the few
operations in TypeScript or compiling the Rust post-processing to WASM avoids ~10 MB. OpenCV's own
DNN text detection/recognition samples exist but add nothing over ONNX Runtime. **Recommendation:
do not ship OpenCV.**

### 2.10 Platform engines

| Engine | Finding |
| --- | --- |
| Apple Vision | `VNRecognizeTextRequest` (macOS 10.15 / iOS 13+, revisions 1–3), Swift `RecognizeTextRequest` (macOS 15 / iOS 18+; `automaticallyDetectsLanguage`, `usesLanguageCorrection`, `customWords`, `minimumTextHeightFraction`, `recognitionLevel`). New **`RecognizeDocumentsRequest` / `DocumentObservation` (macOS 26 / iOS 26+)**: structure with paragraphs, lists, **tables with rows/columns/cells**, and `DataDetectorMatch` (detected data). Source: Apple documentation JSON (`developer.apple.com/tutorials/data/documentation/vision/*.json`). This is the most relevant upgrade for statements on current OS versions; it needs an OS-version gate and Agent 3's measurement. Language correction should stay **off** for amounts (it can rewrite digits toward words) — current Swift settings are Agent 1's. |
| Windows.Media.Ocr | WinRT, Windows 10 10240+. `TryCreateFromLanguage`/`TryCreateFromUserProfileLanguages`, `AvailableRecognizerLanguages`, `MaxImageDimension`, `RecognizeAsync(SoftwareBitmap)` → lines → words with `BoundingRect`, `TextAngle`. One recogniser language per engine instance and only installed OCR language packs; no confidences in the API surface. Callable from Rust via the `windows` crate. Newer "Windows AI" `TextRecognizer` (Windows App SDK, Copilot+ PCs) exists but is hardware-gated — **UNVERIFIED** detail. |
| ML Kit Text Recognition v2 | Bundled artefacts `com.google.mlkit:text-recognition{,-chinese,-devanagari,-japanese,-korean}:16.0.1` (~4 MB per script per architecture), or Play-services unbundled (~260 KB). One recogniser per script. Returns blocks → lines → elements → symbols with corner points, boxes, confidence and rotation. minSdk 23. Sends usage metrics to Google (see licensing). |

### 2.11 Other candidates checked

| Candidate | Version | Finding |
| --- | --- | --- |
| `ocrs` + RTen (Rust) | 0.14.0 / 0.28.0 (2026-11-08) | Pure-Rust, WASM-friendly, but "recognizes the Latin alphabet only"; models CC-BY-SA-4.0 (HierText). Rejected. |
| ncnn / MNN | ncnn 20261020, MNN 3.6.2 | Lighter mobile runtimes; RapidOCR and `ocr-rs` ship PP-OCR in MNN format. Keep as an option if ONNX Runtime is too large on mobile. |
| CnOCR | 2.3.3 (2026-07-05) | Chinese-focused, builds on PP-OCR/RapidOCR detection; Python. No advantage. |
| `tesseract-wasm` | 0.11.0 (2025-10-24), BSD-2 | Smaller Tesseract WASM build by the RTen author; same engine limits. Not worth a switch. |
| GOT-OCR 2.0 | HF `stepfun-ai/GOT-OCR2_0` ≈ 1.4 GB, Apache-2.0 | Generative, GPU-oriented. Rejected (weight and hallucination risk). |
| TrOCR | HF `microsoft/trocr-*-printed` 0.5–2.7 GB, no licence field on the model card | Line-level only (needs a detector), English-centric, generative. Rejected. |
| PaddleOCR-VL 1.6 | ≈ 1.9 GB, Apache-2.0 | See 2.1. Rejected for on-device. |

## 3. Design patterns worth adopting

These are drawn from the implementations above and mapped onto BillieWeather's code.

1. **Stage the pipeline explicitly: page-orientation → detection → crop → line-orientation →
   recognition → assembly.** Each stage is its own ONNX session with its own pre/post-processing,
   as in RapidOCR's `run_ocr_steps`. Benefits: stages can be skipped (screenshots rarely need page
   orientation), measured and swapped independently (e.g. v6 det + Korean v5 rec), and errors can
   say which stage failed.
2. **Text layer first, OCR only what has no text.** Already done in `pdfRaster.ts`; keep it. Add a
   per-page decision record (text-layer / OCR / mixed) so validation knows provenance, as OCRmyPDF
   does with skip/force/redo.
3. **Lazy, shared sessions; one owner.** Create sessions on first use, keep them for the life of the
   worker, never per page. Agent 1's Vision `prepare` step is the same idea; the ORT engine should
   expose the same `prepare` (load + one warm-up inference on a tiny synthetic image).
4. **Run inference in a supervised child process on desktop, a dedicated Web Worker in the
   browser.** A crash, OOM or hang in native inference must not take the app down; cancellation =
   kill the process/terminate the worker, which is the only reliable cancel for ORT (a running
   `Session::run` cannot be interrupted mid-graph; ORT's `RunOptions::terminate` is checked only
   between nodes — **UNVERIFIED** for every op). Reuse `vision_process.rs`'s deadline/self-limit/
   `kill_on_drop` model.
5. **Bound inputs before decoding and before inference.** Byte limit (exists), pixel limit (exists),
   detector long-side limit with an explicit tiling rule for tall screenshots/A4 scans, and a cap on
   detected boxes (`max_candidates 1000` in RapidOCR).
6. **Batch recognition by width.** Sort crops by aspect ratio, batch 6–8, pad to the batch's max
   width (RapidOCR/PaddleOCR). Large CPU win; keeps memory flat.
7. **Memory: disable or bound the ORT CPU arena** (`enable_cpu_mem_arena: false` in RapidOCR) so a
   single large page does not leave the worker hundreds of MB larger for its lifetime; or recycle
   the worker after N pages / M MB.
8. **Process documents page by page with a bounded window** (OnnxTR `page_chunk_size`), stream
   per-page results and per-page errors (already in the contract), never hold all rendered pages.
9. **Language routing table, not engine-wide language flags.** RapidOCR v3.10's `model_routes`:
   language code → model key → file + SHA-256. Use one table for desktop and browser.
10. **Pin every model by hash and ship it with the app or a signed, versioned model pack.** No
    run-time downloads from ModelScope/Hugging Face/CDNs (`oar-ocr` `auto-download`, PaddleOCR.js
    default URLs and ORT CDN fallback must all be off). Record `model id + sha256` in
    `OcrResult.engine.version` for reproducibility.
11. **Confidence plumbing.** CTC gives per-character probabilities; keep the minimum character
    probability for amount tokens, not only the line mean, so a single uncertain digit triggers
    review. Engines without confidences already map to `UNKNOWN_CONFIDENCE`.
12. **Dictionary-aware validation.** If the active recogniser's dictionary cannot emit a symbol
    (e.g. `₩` with the Korean model), validation must not treat its absence as evidence; currency
    must come from locale/context. Expose the dictionary's capability list from the engine.
13. **Two independent readings for amounts when cheap.** On macOS, Vision + PP-OCRv6 disagreeing
    on an amount is a strong review signal. This is an orchestrator policy (Agent 4/5), not an
    engine feature.
14. **Orientation handling inside the engine.** Use the 4-way document classifier once per page
    (6.8 MB) instead of re-running recognition four times like the Tesseract probe; report the
    applied rotation in `OcrPage.rotation`, boxes in the upright frame (contract already says so).
15. **Polygons in the contract.** PP-OCR, Vision and ML Kit all return quadrilaterals; keep the
    axis-aligned box for compatibility but add optional corner points so skewed receipts do not
    merge neighbouring rows.

## 4. Sources

- PaddleOCR repository and docs: <https://github.com/PaddlePaddle/PaddleOCR> (releases API; `docs/version3.x/algorithm/PP-OCRv6/PP-OCRv6.en.md`; `docs/version3.x/module_usage/text_detection.en.md`, `text_recognition.en.md`, `textline_orientation_classification.en.md`, `doc_img_orientation_classification.en.md`; `docs/version3.x/inference_deployment/cross_platform/browser.en.md`; `paddleocr-js/docs/architecture.md`; `docs/version3.x/inference_deployment/others/obtaining_onnx_models.en.md`).
- PaddlePaddle models on Hugging Face: <https://huggingface.co/PaddlePaddle> (API `api/models/PaddlePaddle/<name>?blobs=true`; `inference.yml` of `PP-OCRv6_small_rec_onnx`, `PP-OCRv6_tiny_rec_onnx`, `korean_PP-OCRv5_mobile_rec_onnx`, `PP-OCRv5_mobile_rec_onnx`).
- RapidOCR: <https://github.com/RapidAI/RapidOCR> (`python/rapidocr/config.yaml`, `default_models.yaml`, `main.py`, `inference_engine/onnxruntime/main.py`, `python/MODEL_LICENSES.md`, releases).
- Tesseract <https://github.com/tesseract-ocr/tesseract/releases>; Tesseract.js <https://github.com/naptha/tesseract.js> (`docs/local-installation.md`, releases); tessdata repositories.
- docTR <https://github.com/mindee/doctr> (`doctr/datasets/vocabs.py`, `doctr/models/recognition/crnn/pytorch.py`); OnnxTR <https://github.com/felixdittrich92/OnnxTR>.
- EasyOCR <https://github.com/JaidedAI/EasyOCR> (`easyocr/config.py`, README).
- Surya <https://github.com/datalab-to/surya> (README, `LICENSE`, `MODEL_LICENSE`); Indra <https://huggingface.co/datalab-to/indra-ocr>.
- OCRmyPDF <https://github.com/ocrmypdf/OCRmyPDF> (README, `docs/installation.md`).
- ONNX Runtime: PyPI `onnxruntime`, npm `onnxruntime-web`, Maven `com.microsoft.onnxruntime:onnxruntime-android`, <https://onnxruntime.ai/docs/get-started/with-javascript/web.html>, <https://onnxruntime.ai/docs/tutorials/web/env-flags-and-session-options.html>.
- `ort`: <https://github.com/pykeio/ort> (`docs/core/platform.tsx`, `docs/content/setup/linking.mdx`, `docs/content/backends/web.mdx`), crates.io.
- `oar-ocr`: <https://github.com/GreatV/oar-ocr> (README, `docs/features.md`, `docs/usage.md`).
- Apple Vision documentation JSON for `RecognizeDocumentsRequest`, `DocumentObservation`, `RecognizeTextRequest`, `VNRecognizeTextRequest`.
- Microsoft Learn `Windows.Media.Ocr.OcrEngine`; Google ML Kit text recognition v2 Android guide and ML Kit terms.
