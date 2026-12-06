# Agent B handoff: cross-platform OCR reliability (Stage F)

Label `claude-e5a1502e-b`. Lead `claude-e5a1502e`. Continues [agent-f4-platforms.md](agent-f4-platforms.md) ("Not done yet" 1-4).
Code commit `4620e12c`. Load average during runs 30-47 (shared Mac).

## What was done

| Task | Result |
| --- | --- |
| B1 fallback matrix | `test/ocrPlatforms/fallbackMatrix.test.ts`, 24 tests, through the app's `registerPlatformEngines`: macOS (Vision capability probe no/failing, Vision status unavailable, Vision `engine_unavailable`, ONNX module missing/import fails/model load fails/assets not in manifest/Worker crash on load and on a page/page timeout/load timeout, orchestrator deadline with a manual clock, all engines disabled, every engine failing), Windows (ONNX missing, Worker crash, ONNX timeout + Japanese, all disabled), Web (ONNX ok, crash/timeout, no Worker support, all disabled). Real adapters: Apple Vision adapter over a Tauri `invoke` stand-in, PP-OCRv6 engine over a scripted Worker, lazy loader; only Tesseract is a fake. Each case asserts the next engine reads or a typed `OcrEngineError`, no fetch, no unhandled rejection, `running` 0, Workers terminated, no pending timers; plus a static check that nothing under `services/ocr` imports the store/SQL/ledger (the ledger write path itself is `test/ocr-acceptance/noLedgerWrite.accept.tsx`). No product bug found at this layer. MOCKED engines, not real Vision/Worker processes. |
| B2 offline | `test/ocrPlatforms/offline.test.ts`, 5 tests. Real PP-OCRv6 models and ORT WebAssembly read a synthetic statement with `fetch`, XHR, WebSocket, EventSource, `sendBeacon` and `net.Socket.connect` guarded: the only requests are the four bundled `ocr/onnx/` model files, same origin, 0 denied, 0 sockets. Control: a request redirected to another origin is denied and the engine fails `init_failed`. Also pins the desktop CSP (`default-src 'self'`; `connect-src 'self' ipc: http://ipc.localhost`; `script-src 'self' 'wasm-unsafe-eval'`, no `worker-src` so Workers follow `script-src`, no remote origin), refusal of non-local `assetBase`, and the Worker loader's `credentials: "omit", redirect: "error"`. Node-level, not a browser. |
| B3 real browsers | `test/ocr/onnxBrowser.real.test.ts` (opt-in `BILLIE_OCR_REAL_ONNX_BROWSER=1`; skipped by default, skips with reason when models/browsers are absent): builds the website reader bundle with the production command into `$TMPDIR`, serves it statically, drives the `_browser_ocr` form markup with a synthetic canvas receipt. |
| B3 defect | D-25 (DEFECTS.md): PP-OCR failing after the manifest check ended in the failure message. Reproduced in real WebKit and Chromium, fixed by `withTesseractFallback` in `railsOcrEngine.ts`, `test/railsOcr/engineFallback.test.ts` 7/7. |

## Real-browser evidence (website reader bundle, 64 MB build, synthetic receipt "SYNTHETIC COFFEE / 2026-11-24 / 1 Latte 4.25 / 1 Muffin 6.00 / TOTAL $10.25")

| Browser | Path | Ready | Text | Requests |
| --- | --- | --- | --- | --- |
| WebKit 27.2 (webkit-2388) | PP-OCRv6 | 2.8-3.5 s | exact, all 5 lines; preview total 10.25 USD | 6 onnx (det, cls, rec, dict, ort wasm + glue), 0 Tesseract, 0 off-site, IndexedDB none, no page errors |
| WebKit | manifest without PP-OCR entries | 2.4 s | exact | 0 onnx, 4 Tesseract, 0 off-site |
| WebKit | `PP-OCRv6_rec_small.onnx` request aborted | 2.3 s via Tesseract (before fix: `failure` after 0.75 s) | exact | Tesseract 4, 0 off-site, IndexedDB none |
| Chromium 159 (headless shell 1255) | PP-OCRv6 | 3.2-3.8 s | exact | same as WebKit |
| Chromium | manifest stripped / model blocked | 1.2-1.4 s | exact | same pattern, 0 off-site |
| Firefox | | | | **BLOCKED**: not installed, not downloaded |

WebKit needed no workaround: WASM SIMD, module Worker, `createImageBitmap`/`OffscreenCanvas` all work. Run:
`BILLIE_OCR_REAL_ONNX_BROWSER=1 npx vitest run --maxWorkers=2 test/ocr/onnxBrowser.real.test.ts` (7 pass). Playwright's default Chromium revision is not cached, so the harness picks the newest cached headless shell.
Not covered: (b) the app's own build (Tauri WebView) running ONNX in WebKit. The app uses the same `onnxEngine.ts`/`worker.ts`, so (a) exercises the same Worker, WASM and decode path, but the app bundle with the orchestrator was NOT run in a browser (a full app Vite build was not made); the orchestrator side is covered by B1 with mocks. Tauri's WKWebView itself: NOT TESTED (no app launches).

## Findings for others (not changed by me)

- Rails (website) CSP, `config/initializers/content_security_policy.rb`, sets only `object-src`, `base-uri`, `frame-ancestors`: no `connect-src`/`script-src`, so nothing enforces "OCR cannot reach the network" on the website; only the code does (the real-browser run saw 0 off-site requests). Hardening for the lead/Rails owner: a `connect-src 'self'` for pages with the reader needs `wasm-unsafe-eval` for ORT (and `worker-src 'self'`).
- `onnx/*`: no change needed from this work.

## Platform matrix (update of F4's table)

| Platform | Engines | Evidence now |
| --- | --- | --- |
| macOS | Vision, ONNX, Tesseract last | fallback matrix (mocked engines, real Vision adapter) PASS; Stage D real Vision suites; ONNX real models PASS in Node |
| Windows | ONNX, Tesseract | fallback matrix PASS (mocked); no Windows run: BLOCKED |
| Linux | ONNX, Tesseract | same registration as Windows; no Linux run: BLOCKED |
| iOS / Android | plugin | unchanged from F4; Android ML Kit opt-in = DECISIONS D-23 |
| Chromium (website) | ONNX, Tesseract fallback | REAL: ready ~3.5 s, exact text, 0 off-site, no IndexedDB; fallback on stripped manifest and on blocked model PASS |
| WebKit (website) | same | REAL: same results, ready 2.8-3.5 s |
| Firefox | same | BLOCKED (not installed) |
| Offline (all) | bundled assets only | Node guarded-network test with real models PASS; browser runs show 0 off-site |
