# OCR and document paths — security and privacy audit (Agent 6, Stage A)

Reviewed at `5a4af45` (the OCR files reviewed are byte-identical to `246d66c`, where the review started;
`git diff 246d66c 5a4af45` touches none of them). Line numbers refer to that state. Severity is for this
product (local-first finance app; attacker = whoever produced a document the person imports, or a signed-in
user of the website). Each finding names its evidence: **code** (read), **run** (executed here), or
**BLOCKED** (needs a device/SDK this Mac lacks). Defect ids: [DEFECTS.md](DEFECTS.md).

## Summary by severity

Stage A table below; Stage D status of every id (most are now fixed and verified) is in [DEFECTS.md](DEFECTS.md),
and the Tesseract advisory verdict in [TESSERACT_ADVISORY_REVIEW.md](TESSERACT_ADVISORY_REVIEW.md).

| Sev | Id | Finding | Evidence |
| --- | --- | --- | --- |
| High | D-01 | No pixel limit on the Tesseract path or the shared document path: a ~100 KB PNG that decodes to 100 MP (400 MB RGBA) goes straight to Tesseract WASM (desktop fallback, Windows/Linux, WebApp, Rails browser OCR). Vision and ML Kit refuse > 60 MP; Tesseract and `readLocalDocument` do not | code; run: Tesseract-Node decoded the 100 MP PNG (no error, RSS 692 MB); Chromium/WebKit failed only after 27.7/24.8 s; Vision refused it in 23 ms |
| High | D-17 | Availability: a Neural Engine model compile ran 35+ min at ~100 % CPU while every Vision process waited; with 18 s / 180 s limits and one retry, Vision can be unavailable for whole runs, pushing all documents to the outdated Tesseract (D-15) without a pixel limit (D-01) | run (live `ps` series, cache listing) |
| Medium | D-02 | Server PDF decompression: `Finance::ReceiptIngestion#pdf_text` runs pdf-reader on up to 10 MB with **no timeout**; a 200 KB synthetic PDF (FlateDecode, ratio ~1 000:1) costs **28–30 s CPU** in pdf-reader text extraction; 10 MB would be ~50× that per request (rate limit 30/min/IP). Statement path is bounded by a 12 s `Timeout` and 2 MB | run (`pdf-inflate-bomb.rb`) |
| Medium | D-03 | Rails `LocalOcr.run` reads stdout only after the child exits: output > the 64 KB pipe buffer deadlocks the child until the 20 s kill, then the result is dropped (`nil`) | run (fake command: 968 B ⇒ 10 lines in 0.6 s; 188 KB ⇒ `nil` after 20.5 s) |
| Medium | D-15 | Bundled Tesseract is **5.1.0-288-g2a9c1** (2022 development snapshot; `TessBaseAPI.Version()` from all three shipped `*.wasm.js` cores of tesseract.js-core 7.0.0), zlib 1.2.12. It predates the 26 advisories fixed in Tesseract 5.5.4 (2026-10-28, 17) and 5.5.5 (2026-11-26, 9) for crafted images/model files. Exposure is contained (see below) | run |
| Medium | D-04 | `public/ocr-sw.js` caches `/ocr/*` cache-first under a fixed name `billie-ocr-assets-v1`, with no asset version or hash in the key: after a tesseract.js upgrade a browser keeps the old worker/core/models forever (mismatch, or a poisoned entry never refreshed). No integrity check of cached assets | code (`ocr-sw.js:5,15-25`) |
| Medium | D-05 | Mobile: cancellation never reaches native work and there is no timeout. iOS runs `BillieVision.recognize` on a serial queue (`OcrPlugin.swift:17-29`); Android `Tasks.await(...)` without timeout on a single-thread executor (`OcrPlugin.kt:82,184`): one stuck image blocks every later recognition until the app is killed | code; runtime BLOCKED |
| Medium | D-06 | Android ML Kit usage telemetry: removal of the Data Transport CCT backend is a manifest workaround marked "TODO(verify on device, not done)" (`AndroidManifest.xml:17-25`) | code; BLOCKED (no Android SDK) |
| Medium | D-08 | Test integrity: `test/ocr/browser.real.test.ts` silently skips when Playwright's pinned Chromium (rev 1254) is missing; this Mac has 1255, so the real browser OCR suite **never runs** in a default run (13 skipped) | run |
| Medium | D-09 | Test integrity: the release path (`ops/release-build.sh` → `ops/doctor.sh --tests` with `BILLIE_OCR_ENABLED=0`) excludes `appleVision.real`, `chain.real` and the Rust FFI recognition test | code (`ops/doctor.sh:40-44`) |
| Low | D-18 | A missing or corrupt model is reported only at the 60 s load limit; no CDN fallback is attempted (verified in Chromium and WebKit with all outside requests blocked) | run |
| Low | D-07 | Desktop Vision accepts one job at a time; a concurrent request is refused with `recognition_failed` (`vision_process.rs:77-79`), which the adapter treats as a failed page and silently re-reads with Tesseract | code |
| Low | D-10 | `readLocalDocument` checks the receipt page limit (5) only after extracting the text of up to 20 pages (`readLocalDocument.ts:84-92`) | code |
| Low | D-11 | Receipt API endpoints have no request-body cap before parsing (JSON base64 checked after the body is parsed; multipart up to 10 files); bounded only by the platform (Cloud Run 32 MB) and the 30/min rate limit (`client_api/v1/receipts_controller.rb:14-27`) | code |
| Info | D-12 | Dev app is ad-hoc signed with **no entitlements** (no hardened runtime, no App Sandbox): nothing at OS level stops network access; OCR privacy rests on the CSP and the code | run (`codesign`) |
| Info | D-13 | No integrity (hash) check of OCR assets at load; they are bundled (app) or same-origin (web). Package assets are byte-identical to the pinned npm packages | run |
| Info | — | CSP has no `worker-src`; workers fall back to `script-src 'self'` (fine for Tesseract and pdf.js). Agent 2: onnxruntime-web's built-in proxy worker cannot run under this CSP — a future browser ONNX engine must use its own Worker (`docs/research/ocr/DEPLOYMENT_MATRIX.md:14,119,152`); `crossOriginIsolated` is false, so ORT-Web would be single-threaded | code |

## Bundled Tesseract version and exposure (lead request, 2026-12-02)

- **Version actually shipped:** `tesseract.js` 7.0.0 / `tesseract.js-core` 7.0.0 (`package-lock.json`), engine
  reports `5.1.0-288-g2a9c1` from every shipped core (`tesseract-core-{lstm,simd-lstm,relaxedsimd-lstm}.wasm.js`,
  loaded in Node and `new TessBaseAPI().Version()` called). That is a git-describe of a commit 288 commits
  after the 5.1.0 tag (2022), i.e. pre-5.2.0. Embedded zlib 1.2.12 (2022). The Dev app embeds byte-identical
  files (SHA-256 match, `inspect-dev-app.sh`). Conclusion: the 5.5.4/5.5.5 fixes are **not** included unless
  tesseract.js-core carries private backports; no evidence of that in the package (no changelog entry, no
  newer version string). Status: **FAIL** for "current upstream security fixes".
- **Who supplies input:** images and scanned PDF pages the person picks (statements, receipts, screenshots),
  which may come from third parties (emailed statements, shared receipts). Model files are bundled, never
  user-supplied, so the crafted-model advisories need a tampered bundle (out of scope) — except the browser
  service-worker cache (D-04).
- **Containment:** the engine runs as WebAssembly (memory-safe sandbox: corruption stays inside its linear
  memory; no system calls) in a dedicated Worker (`workerBlobURL: false`, same-origin script), under
  `connect-src 'self' …` in the apps. Realistic impact: crash or endless loop (bounded by the 60 s load / 90 s
  page limits and `worker.terminate()`), memory exhaustion of the WebView process (made worse by D-01), and
  manipulated recognized text (mitigated: every OCR row is reviewed; low-confidence values are flagged).
  Code execution outside the sandbox would need a separate WebView/JS-engine bug.
- **Rating: Medium.** Action (owner A1 for the engine, lead for dependency policy): rebuild or upgrade
  tesseract.js-core on Tesseract ≥ 5.5.5 with a current Leptonica/zlib/libpng, or document the accepted risk;
  add D-01's pixel limit regardless.

## Tesseract advisory review (owner request; Stage D, 2026-12-03 at `f0ffe1f9`)

Full review: [TESSERACT_ADVISORY_REVIEW.md](TESSERACT_ADVISORY_REVIEW.md). It replaces the Stage C draft that
stood here, with corrections: two Tesseract advisories (GHSA-vf7v, GHSA-5vh6) are outside our version range;
libpng CVE-2026-46675 / -33416 / -34757 and the 2026 zlib 1.4 set were added and judged unreachable; IJG libjpeg
is 9a (2014), so CVE-2018-11212 was added. Resource limits are **not** counted as remediation.

- **(i) Fixed in what ships:** none of the 29 Tesseract advisories; no library CVE published after the 2022 pins.
- **(ii) Mitigated by architecture:** 26 Tesseract advisories (19 need a crafted model, and models come only
  from pinned, hash-verified bundled assets; 5 are in code that is compiled out or never run; 2 are out of
  range), all libpng/zlib advisories (APIs not used by Leptonica's `png_read_png` reader), Leptonica
  stream/JPEG 2000/sarray issues, and every libwebp/libtiff/giflib CVE (only PNG and JPEG reach the WASM decoder;
  test-enforced in `documentLimits.accept.ts`).
- **(iii) Open, reachable by an attacker-supplied image:** GHSA-jrf4-mx9r-v94h (use-after-free, multi-language
  reads, the default with Chinese), GHSA-fhxm-qh9p-wc39 (heap OOB write, wide images), GHSA-xwwv-9h8h-xx8h
  (hangs/crashes), CVE-2020-14153 (OOB read in the JPEG decoder), CVE-2018-11212 (possible divide by zero, DoS).
- **Residual risk: Medium** (integrity of recognized values, availability; WebAssembly in a Worker with no host
  access; every value is reviewed before it reaches the ledger). Remediation: rebuild the core from Tesseract
  ≥ 5.5.5 with current libraries and without webp/tiff/gif; meanwhile pass pre-decoded RGBA instead of encoded
  files; keep Tesseract last-resort and ship ONNX as the primary engine on Windows/Linux/Web.

## Area by area

### Untrusted image/PDF parsing, size/pixel/page limits

| Path | Byte limit | Pixel limit | Page limit | Time limit | Verdict |
| --- | --- | --- | --- | --- | --- |
| `readLocalDocument.ts:4,77` (all clients) | 25 MB | **none** | PDF: pdf.js 20 (`checkPdfPageCount`), receipt 5 after reading | pdf.js text 12 s (`pdfText.ts:43`) | D-01, D-10 |
| `pdfRaster.ts:10,56` (scanned pages) | — | 24 MP per rendered page (scale capped) | from caller | **none** around `render.promise` (cancellable) | OK for pixels; no render timeout (Low, noted) |
| Tauri `ocr.rs:20,37` + worker `vision_process.rs:199-206` | 40 MB (both sides) | Swift 60 MP (`BillieVisionOCR.swift:21,36`), checked after `CGImageSourceCreateImageAtIndex` (lazy, header-only) | 1 image per call | 18 s request, 20 s worker self-limit, 180 s preparation | OK (code); runtime: harness |
| Tesseract `tesseractEngine.ts:27-30,184` | — | **none** (`imageSize` reads the header only to report size) | — | load 60 s, page 90 s, terminate on stop | D-01, D-15 |
| iOS plugin | base64 in memory | 60 MP (shared Swift) | — | **none** | D-05 |
| Android `OcrPlugin.kt:60-63,141-175` | base64 in memory | 60 MP; decode budget 16 MP with subsampling; OOM caught | — | **none** | D-05 |
| Rails statements `pdf_statement_extractor.rb:12-16,118-127` | 2 MB | n/a | 20 | 12 s `Timeout` | OK; inflate cost bounded by timeout |
| Rails receipts `receipt_ingestion.rb:89-101,144-149`; `receipt.rb:21-22` | 10 MB | n/a (server does not decode images unless LocalOcr) | 5 (text) | **none** | D-02 |
| Rails `local_ocr.rb:28-39,74-83` | 10 MB | delegated to the command (Vision CLI 60 MP) | — | 20 s kill | D-03 |

### Temp files, permissions, cleanup
- App: none. Images travel by IPC body and the worker's stdin (`vision_process.rs:106-116`); results by stdout.
- Rails `LocalOcr`: `Tempfile.create([...], binmode: true)` block form (0600, removed when the block exits,
  also on exceptions); extension comes from an allow-listed content type, never from the file name. OK.
- Test helpers (`realEngine.ts`, my harness) use `mkdtemp`; mine remove their directories.

### Path traversal via file names
- Clients never use the file name as a path (only `isPdf` extension check, display, and the Rails form's
  `filename` field). Rails: `File.basename(filename.tr("\\", "/"))` (`pdf_statement_extractor.rb:56,92`),
  `File.basename(filename.to_s).first(255)` (`receipt_ingestion.rb:102`); stored via Active Storage. Served
  back with `Content-Security-Policy: sandbox`, `nosniff`, Rails-encoded `Content-Disposition`
  (`receipts_controller.rb:72-79`). PASS.

### Subprocess argument construction
- Rust: `Command::new(current_exe()).arg("--billie-vision-worker").arg(languages).arg(page)`; languages
  validated to `[A-Za-z0-9,-]{≤128}`, page ≥ 1, job id 36 hex/dash (`ocr.rs:46`, `vision_process.rs:45-47`).
  `main.rs` exits 2 on any unknown `--billie-` argument instead of opening the app. PASS.
- Rails: `Open3.popen2(command, languages, path)` (argv array, no shell); command only from env. PASS (D-03 is
  functional, not injection).

### Model and asset integrity
- Package (Dev build 535, commit 5a4af45): worker, 3 cores, 3 models present; SHA-256 equal to the files in
  `node_modules` pinned by `package-lock.json` (sha512 integrity). PASS.
- Browser: service worker cache not versioned by content (D-04); `cacheMethod: "write"` in `railsOcr.ts:12`
  stores models in IndexedDB (models only, no documents).

### CSP compatibility and network
- Desktop CSP (embedded in the Dev binary): `default-src 'self'; img-src 'self' data:; style-src 'self'
  'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' ipc: http://ipc.localhost
  http://localhost:3000 http://localhost:8100`. Tesseract needs `wasm-unsafe-eval` (present) and same-origin
  workers (`workerBlobURL: false`). Runtime compatibility in headless Chromium 1255 and WebKit 2388 with this CSP applied to the harness
  document: real Tesseract read a receipt and a statement with **zero CSP violations and zero requests outside
  the origin** (`browserNetwork.accept.ts`). WKWebView inside the app itself: NOT TESTED (no app launch).
- CDN fallback: `worker.min.js` contains `https://cdn.jsdelivr.net/npm/tesseract.js-core` as a default;
  `tesseractEngine.ts:102` refuses to start without local `corePath`/`langPath`/`workerPath`, so the default is
  never used by app code. Missing or corrupt models (404 / garbage): clean `ocr_failed` after 60 s, **no outside
  request** in either browser (D-18 for the delay).
- Vision: recognition gives identical results with network denied by `sandbox-exec` (appleVision.real PASS).
- Only intended network use near OCR: `receiptUpload.ts` (explicit button, own server, `credentials: "omit"`,
  stable `client_request_id`), pinned by `test/privacy.test.ts`.

### Sensitive text in logs, telemetry, crash output
- No `console.*` in `src/services/ocr*`, `receipt*`, `railsOcr.ts`; no logging in `src-tauri/src/ocr*`; worker
  and preparation stderr go to `/dev/null`; error codes only ("recognition_failed", never text). Kotlin and
  Swift return fixed messages, never exception text. Rails: `filter_parameters` covers `browser_document`,
  `ocr_text`, `extraction`, `total`, … (`FinanceBrowserOcrTest` PASS). PASS (code). ML Kit telemetry: D-06.

### Development build reaching Production or real data
- Dev app CSP allows only `localhost:3000/8100` (Development services on Neon `development`);
  `scripts/tauri.mjs:48-57` refuses to build the Dev variant against a non-local server; the Dev identifier
  `com.billieweather.client.dev` keeps its own SQLite folder, WebView storage and keychain entry. No OCR code
  path makes a request of its own. PASS (code + embedded CSP). `dev-local.json` opener permission is Dev-only.

### OCR default-off
- Dev app at 5a4af45: deployed `ocrFeature` chunk is `const s=!1` (OCR disabled). `tauri.mjs:175` defaults
  `VITE_BILLIE_OCR_ENABLED` to `"0"`; Rails `LocalOcr.enabled?` requires `BILLIE_OCR_ENABLED=1`. Note: the Dev
  app still ships every OCR asset (~25 MB) and the Vision worker modes; they are unreachable from the UI while
  the flag is off, but `--billie-vision-worker` is callable by anyone who can run the binary (harmless: reads
  stdin, writes JSON). PASS.

### Dependency audits (no install)
- `npm audit --omit=dev` and full `npm audit` in `clients/universal`: **0 vulnerabilities**.
- `bundle-audit check` (Gemfile.lock copy, Ruby 4.0.9 shim): **No vulnerabilities found**.
- `cargo-audit` on `src-tauri/Cargo.lock` (578 crates): **0 vulnerabilities**, 6 warnings — unmaintained
  `chrono` (RUSTSEC-2026-0543), `proc-macro-error` (2024-0370), `zbus_names`/`zvariant`/`zvariant_derive`
  (2026-0370/0371/0372); unsound `glib` 0.18.5 (2024-0429, Linux GTK only). None is in an OCR path.
  The tesseract.js-core native code (D-15) is invisible to npm audit.
