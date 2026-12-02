# OCR deployment matrix

Agent 2 (`claude-fc3986bc-a2`), 2026-12-02. Desk research; no build was attempted. Every route
below runs **without Python on the user's machine**. Sizes are published artefact sizes (model
files from Hugging Face, runtime packages from PyPI/npm/Maven) unless marked ESTIMATE; real bundle
deltas need a build, which is Agent 3's or the integrator's job.

## App facts that constrain every route (read from the repository)

| Fact | Where | Consequence |
| --- | --- | --- |
| macOS `minimumSystemVersion: "11.0"` | `clients/universal/src-tauri/tauri.conf.json` | ONNX Runtime requires **macOS ≥ 13.4** (`ort` docs). Either raise the minimum, or load ONNX Runtime with `load-dynamic` and report the ORT engine unavailable below 13.4 (Vision still covers those Macs). Statically linking an ORT binary built for 13.4 into an app that claims 11.0 would crash at launch on older systems. |
| `bundle.targets: "all"`; macOS builds today are arm64 (UNVERIFIED whether a universal x86_64 slice is produced) | same | `ort` has **no prebuilt macOS x86_64** binary. A universal app needs an ORT built from source for x86_64, or the ORT engine is arm64-only. |
| CSP `script-src 'self' 'wasm-unsafe-eval'`, `connect-src 'self' ipc: …` | same | WASM allowed; models must come from the app origin (good: no CDN by construction). ORT-Web's built-in proxy worker "cannot work in a Content Security Policy (CSP) restricted environment", so we use our own Worker. |
| No `Cross-Origin-Opener-Policy`/`Cross-Origin-Embedder-Policy` headers | `vite.config.ts`, `tauri.conf.json` (searched) | `crossOriginIsolated` is false, so **onnxruntime-web runs single-threaded** in the WebView and the WebApp unless the lead adds COOP/COEP (Tauri custom-protocol response headers; web server headers). Plan for single-thread performance. |
| Engines must be `location: "device"` | `packages/finance-core/src/universal/ocr.ts` | All routes below are on-device. |

## Matrix: project × platform

Legend: **R** recommended route, **A** acceptable alternative, **X** not viable, **—** not applicable.

| Project | macOS | Windows | Linux | iOS | Android | Browser / WebApp |
| --- | --- | --- | --- | --- | --- | --- |
| Apple Vision | **R** (existing) | — | — | **R** (existing plugin) | — | — |
| PP-OCRv6 + ONNX Runtime (Rust `ort`) | **R** as 2nd engine, arm64, macOS ≥ 13.4 | **R** primary | **R** primary | A (static ORT, iOS ≥ 15.1) | A / R if ML Kit rejected | — |
| PP-OCRv6 + onnxruntime-web (Worker) | A (inside WebView; slower than native) | A | A | X (WKWebView memory) | X | **R** |
| Tesseract.js WASM | **R** fallback (existing) | **R** fallback (existing) | **R** fallback (existing) | X unless measured | X unless measured | **R** fallback (existing) |
| ML Kit Text Recognition v2 | — | — | — | — | **R** (existing, unverified; conditions) | — |
| Windows.Media.Ocr | — | A (optional, never sole) | — | — | — | — |
| `oar-ocr` crate (PP-OCR on `ort`) | A (vendor or depend) | A | A | A (UNVERIFIED on iOS) | A (UNVERIFIED) | — |
| PaddleOCR.js SDK | — | — | — | — | — | A (reference; needs local asset pinning, brings OpenCV.js) |
| Native libtesseract | A | A | A | A | A | — |
| MNN / ncnn PP-OCR | A | A | A | A (smaller) | A (smaller) | X |
| RapidOCR / PaddleOCR Python | X (Python) | X | X | X | X | X |
| docTR / OnnxTR | X (no CJK) | X | X | X | X | X |
| EasyOCR | X (PyTorch, licence) | X | X | X | X | X |
| Surya / Indra | X (licence) | X | X | X | X | X |
| OCRmyPDF | X (Python, AGPL Ghostscript) | X | X | X | X | X |
| PaddleOCR-VL / GOT / TrOCR | X (size) | X | X | X | X | X |

## Recommended route per platform

### macOS (Tauri desktop)

1. **Apple Vision** stays first (existing `ocr-apple/BillieVisionOCR.swift`, worker process).
   Optional upgrade gated on macOS 26: `RecognizeDocumentsRequest` for table/paragraph structure.
2. **PP-OCRv6 small on ONNX Runtime** as a second engine:
   - A new `ocr-onnx` mode of the existing helper binary, mirroring `vision_process.rs` (child
     process, stdin image bytes, JSON out, deadline, `kill_on_drop`). The worker owns the sessions.
   - `ort` with `load-dynamic`; `libonnxruntime.dylib` shipped in `Contents/Frameworks` (signed and
     notarised with the app), loaded with `ort::init_from(path)`; on macOS < 13.4 or on failure the
     engine reports `engine_unavailable`.
   - Models in `Contents/Resources/ocr/` with SHA-256 checked at load (or `include_bytes!` into the
     helper; costs binary size, avoids file tampering questions).
   - CPU execution provider first. CoreML EP only if Agent 3 shows a win: PP-OCR's dynamic widths
     usually force CPU fallback partitions.
3. **Tesseract.js** last resort (existing).

Package delta (ESTIMATE): ORT dylib ~20 MB (arm64; the PyPI wheel is 22.5 MB compressed including
Python bindings) + models 32 MB (det+rec+line-orientation) + optional Korean 13.4 MB + optional
page orientation 6.8 MB ≈ **52–72 MB uncompressed**, maybe 35–50 MB in the DMG.

### Windows (Tauri desktop, WebView2)

1. **PP-OCRv6 small on ONNX Runtime** in a helper process, same protocol as macOS.
   - Ship `onnxruntime.dll` next to the executable and load it by absolute path with `load-dynamic`.
     Pitfall: Windows 10/11 ship an older `onnxruntime.dll` in `System32` (Windows ML); loading by
     bare name can pick that one. Always load by full path. (Documented as a known `ort` pitfall;
     the linking page text was not retrievable in full — **UNVERIFIED** quote.)
   - `ort` prebuilts "require a recent version of Windows 11 and Visual Studio 2022 (≥ 17.14)". For
     Windows 10 support, build ONNX Runtime ourselves or use Microsoft's official release zip
     (supports Windows 10 — **UNVERIFIED** for 1.32).
   - DirectML EP optional later; CPU first.
2. **Tesseract.js** fallback (existing, WebView2 supports WASM SIMD).
3. **Windows.Media.Ocr** only as an optional extra signal (installed-language dependent, no
   confidences); reachable from Rust through the `windows` crate (`Windows::Media::Ocr`).

Package delta (ESTIMATE): ORT DLL ~15–17 MB (x64 wheel 16.7 MB) + models as above.

### Linux (Tauri desktop, WebKitGTK)

1. **PP-OCRv6 small on ONNX Runtime**, helper process, `libonnxruntime.so` shipped in the AppImage /
   deb / rpm and loaded by path.
   - `ort` prebuilts need **glibc ≥ 2.39 and libstdc++ ≥ 13.2 (Ubuntu ≥ 24.04, Debian ≥ 13)**. For
     Ubuntu 22.04-class systems use Microsoft's release build (manylinux_2_28 per the PyPI wheels)
     or build from source.
2. **Tesseract.js** fallback. WebKitGTK WASM performance is the weakest of the WebViews — another
   reason to keep the main engine native.

### iOS (Tauri mobile)

1. **Apple Vision** via the `billie-ocr` plugin (existing, compiled against stubs only).
2. Only if Agent 3 shows Vision is insufficient for a language (e.g. Korean amounts): **ONNX Runtime
   statically linked** (`ort` prebuilt for iOS arm64, iOS ≥ 15.1) with PP-OCRv6 tiny/small. iOS
   forbids loading downloaded executable code, but ONNX models are data, so a downloadable model
   pack is allowed (**UNVERIFIED** against current App Review text). Memory limits on older phones
   make medium impossible.
3. Tesseract.js in WKWebView: not offered unless measured.

### Android (Tauri mobile)

1. **ML Kit v2 bundled** (existing): needs one recogniser per script (Latin + Chinese + Japanese +
   Korean ≈ 4 MB each per ABI), and the privacy disclosure for Google metrics.
2. **PP-OCRv6 on ONNX Runtime** via `ort` (prebuilt Android arm64/x64, API ≥ 24) in the Rust side of
   the app or the `onnxruntime-android` AAR (1.32.0; 59.3 MB AAR for all ABIs, ~15–20 MB per ABI —
   ESTIMATE). Becomes rank 1 if the product decides ML Kit's telemetry is unacceptable. App minSdk
   must be ≥ 24 for ORT (ML Kit needs 23).
3. Ship per-ABI APKs/AAB splits so users download one ORT copy.

### Browser WebApp

1. **PP-OCRv6 (tiny or small) on onnxruntime-web 1.31.x**, our own pipeline in a dedicated
   module Worker:
   - Import the WASM-only entry (`ort-wasm-simd-threaded.wasm`, 14.9 MB) by default; the JSEP/WebGPU
     build (29.5 MB) only where WebGPU exists and only if Agent 3 shows a gain.
   - Set `env.wasm.wasmPaths` to the app's own `/ocr/ort/` path with files from the same
     onnxruntime-web build (mismatches fail to initialise). Never leave it unset (PaddleOCR.js falls
     back to a CDN in that case).
   - Turn the ORT proxy worker off (we are already in a worker; proxy is incompatible with CSP).
   - Single-threaded unless COOP/COEP are added. Expect several seconds per page.
   - Cache models and WASM through the existing OCR service worker (`ocr-sw.js`), keyed by SHA-256.
     Download on first use, not on page load: 14.9 MB WASM + 6.3 MB (tiny) or 31 MB (small) models.
   - Cancellation: `worker.terminate()`, then recreate lazily.
   - Pre/post-processing in TypeScript (resize/normalise, DB threshold, contours, min-area rect,
     Clipper offset via `clipper-lib` BSL-1.0, perspective crop on OffscreenCanvas, CTC decode) —
     no OpenCV.js.
2. **Tesseract.js** fallback (existing).

## Model distribution and updates

| Option | Pros | Cons | Verdict |
| --- | --- | --- | --- |
| Bundle models in the app (desktop) | Offline from first launch; code-signed; reproducible | +32–52 MB per app | **Recommended for det + rec + line-orientation** |
| Optional model pack downloaded on demand (Korean, page orientation, medium tier) | Smaller base app | Needs a signed manifest + SHA-256 + our own hosting; first use requires network | Later, if size matters |
| Browser: service-worker cache keyed by hash | Already built for Tesseract | Evictable by the browser; first use online | **Recommended** |
| Run-time download from Hugging Face / ModelScope / CDNs | — | Third-party network call on user action; supply-chain risk; violates current adapter rule | **Never** |

Model updates ride app releases. Every model file gets a manifest entry: name, upstream source
(e.g. `PaddlePaddle/PP-OCRv6_small_rec_onnx@<commit>`), SHA-256, licence, modification note. Model
weights are not committed to this public repository (COMMON_RULES); the build fetches pinned
files into a gitignored directory and verifies hashes.

## Known pitfalls (collected)

1. **ORT OS floors**: macOS 13.4, iOS 15.1, Android API 24, Windows prebuilt needs recent Windows
   11, Linux prebuilt needs glibc 2.39. Our macOS minimum is 11.0.
2. **No macOS x86_64 ORT prebuilt in `ort`.**
3. **`ort` is still 2.0.0-rc.15**: API churn between RCs is real (rc.12 → rc.15 in 2026). Pin the
   exact version.
4. **Windows `System32\onnxruntime.dll` shadowing**: load by absolute path.
5. **Mismatched onnxruntime-web JS and WASM** fail to initialise.
6. **ORT-Web proxy worker** incompatible with WebGPU and with CSP; use own worker.
7. **No cross-origin isolation** → single-threaded WASM.
8. **CoreML/DirectML with dynamic shapes** often partition the graph and fall back to CPU; measure.
9. **Detector input limits**: PaddleOCR/RapidOCR defaults (`limit_side_len 736`, `max_side_len 2000`)
   lose small text on tall screenshots and 300 dpi pages; needs tiling or larger limits.
10. **Dictionary gaps**: Korean model has no `₩`; v6 tiny has no kana, `円` or `圓`; v6 has no Hangul.
11. **Memory**: ORT CPU arena grows to the largest page seen; disable arena or recycle the worker.
12. **Cancellation**: a running ORT `run` is not reliably interruptible; kill the process/worker.
13. **Signing**: the ORT dylib/DLL must be signed with the app (macOS notarisation, Windows
    Authenticode); `copy-dylibs`/`download-binaries` features fetch binaries at build time from
    pyke's CDN — prefer pinning Microsoft's release artefacts with hashes in the build.
14. **PaddleOCR.js / oar-ocr defaults download models** (remote URLs / ModelScope `auto-download`);
    both must be configured off.
