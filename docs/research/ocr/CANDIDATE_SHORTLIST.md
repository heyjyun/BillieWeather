# OCR candidate shortlist

Agent 2 (`claude-fc3986bc-a2`), 2026-12-01. Companion documents:
[OPEN_SOURCE_OCR_RESEARCH.md](OPEN_SOURCE_OCR_RESEARCH.md) (technical study),
[LICENSING_MATRIX.md](LICENSING_MATRIX.md) (verdicts and sources),
[DEPLOYMENT_MATRIX.md](DEPLOYMENT_MATRIX.md) (project × platform routes).

This is desk research from primary sources (repositories, model cards, registries, vendor
documentation). Nothing here was installed or run. Accuracy and speed on BillieWeather's documents
are **NOT TESTED** by this agent; every ranking below is a hypothesis for Agent 3's benchmark to
confirm or overturn. Licensing statements are an engineering review, not legal advice.

## Recommendation in one paragraph

Add one new engine family: **PP-OCRv6 models (Apache-2.0 weights, official ONNX files) executed with
ONNX Runtime**, through Rust `ort` in a supervised worker process on desktop, and through
`onnxruntime-web` in a Web Worker in the browser. Keep **Apple Vision** as the first engine on
macOS/iOS and keep **Tesseract.js** as the last-resort engine everywhere, because it is the only
candidate already shipping and needs no new native code. Do not ship Surya, EasyOCR, docTR,
OCRmyPDF, PaddleOCR-VL or any other VLM/transformer OCR inside the app. No route below needs Python
on the user's machine.

Why PP-OCRv6 rather than PP-OCRv5/v4: one recognition model covers Simplified Chinese, Traditional
Chinese, English, Japanese and 46 Latin-script languages (German, Spanish and French are in the
list), which removes the per-script model switching that today makes Tesseract read each page twice.
**Korean is not covered by PP-OCRv6** (its 18,708-entry dictionary has zero Hangul syllables); it
needs the separate `korean_PP-OCRv5_mobile_rec` model (13.4 MB ONNX), selected by language hint.
Sources are in the research document, section 2.1.

Findings added 2026-12-02 that change how the engines must be used (checked in the models'
`inference.yml` dictionaries and in the app's `tauri.conf.json`):

- **The Korean recogniser cannot output `₩`** (nor `￥`, fullwidth `－`, `円`, `元`). On Korean
  statements the currency must come from locale/context (`원`, account currency) or from a second
  read of the amount crop with the v6 model. Validation must not treat a missing `₩` as evidence.
- **PP-OCRv6 tiny has no kana, no `円` and no `圓`** (6,904-entry dictionary): unusable for Japanese
  and weak for Traditional Chinese amounts. Tiny is only a candidate for English/Latin/Simplified
  Chinese screenshots in the browser.
- **The app declares macOS 11.0 as its minimum; ONNX Runtime needs macOS 13.4.** The ORT engine
  must be loaded dynamically and report itself unavailable on older systems (Vision still covers
  them), or the minimum must rise. `ort` also has no prebuilt for macOS x86_64.
- **No COOP/COEP headers are set**, so onnxruntime-web will run single-threaded in the WebViews and
  the WebApp unless the lead adds them.
- **Apple `RecognizeDocumentsRequest` (macOS 26 / iOS 26)** returns tables with rows, columns and
  cells. It is a cheap, licence-free structure upgrade for statements on current systems and should
  be benchmarked next to plain text recognition.

## Ranked shortlist per platform

Rank 1 is the engine to try first; lower ranks are fallbacks in order. "PP-OCRv6/ORT" means the
official `PaddlePaddle/PP-OCRv6_small_{det,rec}_onnx` models plus `PP-LCNet_x0_25_textline_ori_onnx`
(and `korean_PP-OCRv5_mobile_rec_onnx` when Korean is requested) on ONNX Runtime.

| Platform | Rank 1 | Rank 2 | Rank 3 | Notes |
| --- | --- | --- | --- | --- |
| macOS (Tauri) | Apple Vision (existing worker process; `RecognizeDocumentsRequest` on macOS 26+) | PP-OCRv6/ORT via Rust `ort` (`load-dynamic`), in the same kind of supervised child process; arm64 and macOS ≥ 13.4 only | Tesseract.js WASM (existing) | Vision is free in package size and already integrated. PP-OCRv6 gives a second, independent reading for amounts, which is what the financial validators need when the two disagree. |
| Windows (Tauri) | PP-OCRv6/ORT via Rust `ort` (CPU provider; DirectML optional later) | Tesseract.js WASM (existing) | `Windows.Media.Ocr` only as an optional extra, never the sole engine | `Windows.Media.Ocr` recognises one language per call and only languages whose Windows language pack with OCR is installed, so it cannot be relied on for CJK on an English Windows install. |
| Linux (Tauri) | PP-OCRv6/ORT via Rust `ort` | Tesseract.js WASM (existing) | none | No system OCR API. WebKitGTK is the weakest WebView for WASM, which is one more reason to run the main engine natively. |
| iOS (Tauri) | Apple Vision (existing plugin) | PP-OCRv6/ORT via `ort` statically linked, **only if** Agent 3 shows Vision is insufficient | none | Tesseract.js in WKWebView on a phone is slow and memory-hungry; treat as not offered unless measured. |
| Android (Tauri) | ML Kit Text Recognition v2, bundled models (existing, unverified) | PP-OCRv6/ORT via `ort` + ONNX Runtime Android | none | ML Kit needs one recogniser per script (Latin, Chinese, Japanese, Korean) and sends usage metrics to Google; see licensing. If the privacy position is "no third-party telemetry at all", PP-OCRv6/ORT becomes rank 1 on Android. |
| Browser WebApp | PP-OCRv6 on `onnxruntime-web` (WASM, WebGPU when available) in a Web Worker, own pipeline code | Tesseract.js WASM (existing) | none | Models must be self-hosted and cached by the existing OCR service worker; never loaded from a CDN. |

Tier choice for PP-OCRv6: start with **small** (det 9.9 MB + rec 21.2 MB ONNX). **tiny** (1.8 MB +
4.5 MB) drops Japanese and loses about 8 points of recognition accuracy on the vendor's own
benchmark, so it is only a candidate for the browser/mobile download budget. **medium** (62 MB +
76.5 MB) is 4–9× slower on CPU in the vendor's table and is not proposed for the default package.

Approximate added package size per desktop platform (model files verified on Hugging Face; runtime
library size is an estimate until Agent 3 measures a real build):

| Item | Size |
| --- | --- |
| PP-OCRv6_small det + rec (ONNX, FP32) | 31.0 MB |
| Text-line orientation `PP-LCNet_x0_25_textline_ori` | 1.0 MB |
| Korean `korean_PP-OCRv5_mobile_rec` (optional, could be downloaded on demand) | 13.4 MB |
| Document orientation `PP-LCNet_x1_0_doc_ori` (optional; four-way page rotation) | 6.8 MB |
| ONNX Runtime CPU shared library | about 15–25 MB per architecture (ESTIMATE from the 1.32.0 wheels: macOS arm64 22.5 MB, Windows x64 16.7 MB, Linux x64 27.8 MB compressed, including Python bindings; NOT MEASURED as a bare library) |
| onnxruntime-web WASM (browser only) | 14.9 MB CPU-only `ort-wasm-simd-threaded.wasm`; 29.5 MB with WebGPU (JSEP) |
| Character dictionaries | under 0.2 MB |

For comparison the Tesseract.js assets shipped today are about 20 MB for eng + chi_sim + chi_tra
(comment in `clients/universal/src/services/ocr/tesseractEngine.ts`); adding jpn, kor, spa, fra and
deu traineddata would add roughly 25–30 MB more (npm package sizes in the research document).

## Explicit rejections

| Candidate | Verdict | Reason |
| --- | --- | --- |
| Surya (datalab-to/surya 0.24.0, "Surya 2.5") | Reject | Weights are under a modified AI Pubs OpenRAIL-M licence: no use above USD 5M revenue or funding, no use by anything that competes with Datalab, mandatory pass-through of use restrictions to our users, and a share-alike clause that reaches the **output**. It now runs through a VLM server (`vllm` or `llama.cpp`), which is far too heavy for a consumer app. |
| Indra OCR 1.2.0 (Datalab, CPU-first ONNX, ~76 MB) | Reject | Same Datalab model licence family (`datalab-openrail-m`, "free for research, personal use, and qualifying startups below the $5M threshold"). |
| EasyOCR 1.7.2 | Reject | PyTorch-only runtime, last release 2024-09-24, one recognition model per script family, and the provenance/licence of the pretrained weights and their training data is not documented beyond the repository's Apache-2.0 file (UNVERIFIED). No advantage over PP-OCRv6. |
| docTR 1.2.0 / OnnxTR 0.10.0 | Reject for this app | Clean Apache-2.0 and a good ONNX story, but the pretrained recognition vocabularies are Latin-centric; there is no pretrained CJK recogniser to ship. Design patterns adopted (see research document). |
| OCRmyPDF 17.14.2 | Reject as a component; adopt its patterns | It is a Python application that requires external Ghostscript (AGPL-3.0) and Tesseract. We do not need a searchable-PDF writer; we need text and boxes. |
| PaddleOCR Python package / PaddlePaddle runtime | Reject as a runtime | Requires Python and the Paddle inference library. We only take the model files (ONNX). |
| PaddleOCR-VL 1.6, GOT-OCR 2.0, TrOCR, other VLM/transformer OCR | Reject for on-device default | Hundreds of MB to GB of weights, seconds to minutes per page on CPU, and generative decoders can hallucinate digits. PP-OCRv6's own documentation shows VLMs "introduce hallucinated corrections based on linguistic priors"; that is unacceptable for amounts. |
| PP-StructureV3 full pipeline (layout + table models) | Not now | Layout model 129 MB, table structure model 365 MB. Row reconstruction from word boxes in `packages/finance-core` already does the job for statements. Revisit only if Agent 3 shows table reading fails. |
| RapidOCR Python package | Use for benchmarking only | Excellent reference implementation and a model registry with SHA-256 hashes, but it is a Python package. Its ONNX models are the same PaddleOCR weights (Apache-2.0); we can take models from either source. |
| `ocrs` (Rust, RTen) | Reject | Latin alphabet only; "early preview" by its own README. |
| `paddleocr-js` 0.4.2 as a dependency | Do not adopt as-is | Official and Apache-2.0, but it bundles OpenCV.js (about 10 MB), downloads models from remote URLs by default and falls back to a CDN for the ONNX Runtime WASM files in worker mode. A privacy-first app must pin every asset locally; it is simpler to own a small pipeline on `onnxruntime-web`. Good reference for the worker protocol. |
| MNN / ncnn deployments (`ocr-rs`, RapidOCR MNN) | Hold | Smaller runtime than ONNX Runtime and good on ARM phones, but another inference stack and converted model format to maintain. Reconsider for iOS/Android only if ONNX Runtime's size is a problem. |
| Native Tesseract (libtesseract 5.5.5) | Hold | Would be faster than the WASM build, but adds a C++ build (Leptonica) on five platforms for the weakest engine in the set. Tesseract.js already covers the fallback role. |
| `Windows.Media.Ocr` as primary | Reject as primary | Depends on installed Windows language packs; single language per call; no confidence values. |
| Cloud OCR of any kind | Out of scope | The engine contract only accepts `location: "device"`. |

## Open questions for Agent 3's benchmarks

Each question names the measurement that settles it.

1. **Amount fidelity.** On synthetic receipts and statements, the exact-match rate for amounts
   including sign, decimal separator, thousands separator and currency symbol (¥ ￥ $ € £ ₩ and ISO
   codes), per engine: Apple Vision, PP-OCRv6 small, PP-OCRv6 tiny, PP-OCRv5 mobile, Tesseract. The
   PP-OCR dictionary must be checked to contain every currency symbol we expect; a symbol absent
   from the dictionary can never be output.
2. **Minus signs and parentheses.** Leading "-", trailing "-", "(123.45)", "CR"/"DR", full-width
   "－" and the Unicode minus "−". CTC decoders drop thin isolated glyphs more often than letters.
3. **Does PP-OCRv6 small beat Apple Vision anywhere that matters?** If not on macOS, PP-OCRv6 is
   only a second opinion there and its cost is package size.
4. **small versus tiny.** Whether tiny is good enough for screenshots (clean, rendered text) so the
   browser can download 6 MB instead of 31 MB. Tiny has no Japanese.
5. **Korean.** Quality of `korean_PP-OCRv5_mobile_rec` on Korean statements with Latin digits, and
   whether running the multilingual v6 recogniser on Korean text fails loudly (low confidence) or
   silently (confident garbage). This decides whether language hints are mandatory.
6. **Simplified versus Traditional Chinese.** PP-OCRv6 outputs whatever glyph it sees, so the
   Tesseract two-pass `scriptVariants` workaround should be unnecessary. Confirm on mixed documents.
7. **Detection input size.** PP-OCR detection resizes the long side (RapidOCR `max_side_len: 2000`,
   PaddleOCR `limit_side_len`). Tall phone screenshots and 300 dpi A4 scans (2480×3508) need either
   a larger limit or tiling. Measure small-text recall versus latency at 960, 1536, 2000 and tiled.
8. **Word boxes.** The engine contract wants words with boxes. PP-OCR returns one polygon per text
   line; word boxes come from CTC column positions (RapidOCR `return_word_box`). Measure whether
   those boxes are accurate enough for the column reconstruction in `finance-core`, or whether
   line-level boxes plus the existing row joiner are better.
9. **Latency and memory**, cold and warm, per page: 12 MP receipt photo, 1170×2532 screenshot, 300
   dpi A4 scan. ONNX Runtime with 2 and 4 intra-op threads; arena on and off (RapidOCR disables the
   CPU memory arena by default). Peak RSS of the worker process.
10. **INT8 quantisation.** Whether dynamic or static INT8 of the detector and recogniser keeps amount
    accuracy. Quantised recognisers are known to lose rare characters first; do not ship INT8
    without this measurement.
11. **onnxruntime-web in the real WebViews.** WASM SIMD single-thread versus multi-thread (needs
    cross-origin isolation) versus WebGPU, in Chrome, Safari/WKWebView, WebView2 and WebKitGTK.
12. **CoreML / DirectML execution providers.** Dynamic input shapes usually make CoreML fall back
    to CPU for PP-OCR; measure before adding provider-specific builds.
13. **ML Kit on a real Android device**: the two open assumptions in
    `clients/universal/src-tauri/plugins/billie-ocr/README.md` (Latin coverage of the Chinese model,
    real confidence values).
14. **Rotation.** Quarter-turn pages and upside-down receipts with and without the document
    orientation classifier; compare against the Tesseract four-rotation probe.
15. **Korean currency.** On synthetic Korean statements, how often the amount is right but `₩` is
    missing (Korean model), versus re-reading the amount crop with PP-OCRv6 small.
16. **Apple `RecognizeDocumentsRequest`** (macOS 26) versus `VNRecognizeTextRequest`: table cell
    accuracy and amount fidelity on synthetic statements; and with language correction off versus
    on, since correction can rewrite digit strings.
17. **Tesseract.js core provenance.** Which Tesseract version `tesseract.js-core` 7.0.0 is built
    from, and whether the 5.5.3–5.5.5 security fixes for crafted images are included (inputs are
    user files).

## Suggested integration order (for the lead's Stage B/C plan)

1. Browser and Windows/Linux get the largest gain (today they only have Tesseract): PP-OCRv6 small
   on `ort` in a helper process for desktop; onnxruntime-web in a Worker for the WebApp.
2. macOS second engine and Korean routing once Agent 3's numbers justify the size.
3. Android ORT only if ML Kit fails verification or its telemetry is ruled out; iOS ORT only on a
   measured Vision gap.
