# Agent F4 handoff: cross-platform architecture and reliability (Stage F)

Label `claude-fc3986bc-f4`. Lead `claude-fc3986bc`. Task list: [OCR_STAGE_F.md](../../progress/OCR_STAGE_F.md).

## Checkpoint (2026-12-05, stopped by the STOP file after commit f1eb5ca2)

Committed `f1eb5ca2`: D-05 (Android OcrJobs/OcrPlugin, iOS OcrPlugin + BillieVisionCancellation, JS
mobilePluginEngine job id/deadline/cancel, mobileEngine health), D-06 (`mlkit` family, opt-in only, not in
`all`; manifest evidence), D-20 comment, `visionEmbedsTesseractFallback` dep (F1 request), tests.

Evidence:
- `npx vitest run --maxWorkers=2 test/ocrOrchestrator test/ocrPlatforms test/desktopOcr.test.ts test/ocrDeferral.test.ts test/ocrAssetsPlatform.test.ts ../../packages/finance-core/test/ocrContract.test.ts`:
  149 pass, 3 skipped (opt-in real). `tsc --noEmit` (client) clean. Load average ~32.
- Negative control: mobilePlugin.test.ts against HEAD's adapter: 5/8 fail (incl. "cancellation releases the engine").
- `sh clients/universal/src-tauri/plugins/billie-ocr/ios/Tests/macos-harness/run.sh`: 14/14 PASS
  (timeout 1.05 s, busy, queued-past-deadline never starts; real Vision cancel returns 30–360 ms after cancel,
  next job reads). First real read after a new binary path: 88–117 s (ANE compile, D-17 behaviour).
- `xcrun swiftc` app-mode static library of BillieVisionOCR.swift: builds, exports billie_vision_recognize/free.
- ML Kit AARs from Google Maven (sha256): common-18.11.0 66408a08…, text-recognition-chinese-16.0.1 cb81f803…,
  text-recognition-bundled-common-17.0.0 fb1d4e26…, transport-backend-cct-2.3.3 b22a14d5…, transport-runtime-2.2.6 d83ad23c….
  Only network backend: cct meta-data on TransportBackendDiscovery (removed by our manifest); OCR .so has no
  socket symbols. Google documents no ML Kit telemetry opt-out (terms, android-data-disclosure).

BLOCKED: Kotlin compile/JUnit (no JDK, no Android SDK); iOS SDK build (CLT only); device network capture;
cargo (not run; no Rust code changed, only build.rs string list and comments).

## Not done yet (next session) -- items 1-4 were done by Agent B, see [agent-b-platforms.md](agent-b-platforms.md)

1. Fallback tests via registerPlatformEngines on macOS/Windows/Web: Vision unavailable, ONNX module/model
   missing, worker crash, timeout, all engines disabled; cite import suites with OCR off.
2. Offline: CSP + Worker fetch scope, fetch-denied test.
3. ONNX in Playwright WebKit (webkit-2388 installed; Firefox NOT installed => BLOCKED; no downloads).
4. Platform matrix + OCR_ARCHITECTURE.md / DECISIONS.md D-23 (mlkit opt-in), ACCEPTANCE_MATRIX rows via F6
   (docs/qa/ocr is claimed by F6).

## Platform matrix (state at f1eb5ca2)

| Platform | Engines | Models / integrity | Evidence |
| --- | --- | --- | --- |
| macOS | Apple Vision, ONNX (if built), Tesseract last resort | OS Vision; ONNX models hashed by fetch-models + build gate (D-23) | Stage D real suites PASS; harness above |
| Windows | ONNX (if built), Tesseract | same gate | BLOCKED (no Windows; CI universal-client.yml not inspected yet) |
| Linux | ONNX (if built), Tesseract | same gate | BLOCKED (no Linux run) |
| iOS | Apple Vision via plugin (`mobile`) | OS | logic PASS on macOS harness; device/SDK BLOCKED |
| Android | ML Kit via plugin, only if `mlkit` named | bundled AAR | static config test PASS; device BLOCKED |
| Chromium | ONNX (if built), Tesseract | SW manifest SHA-256 (D-04) | Stage D PASS (Tesseract); ONNX NOT TESTED |
| WebKit | same | same | Tesseract PASS (Stage D); ONNX NOT TESTED |
| Firefox | same | same | BLOCKED (browser not installed, no downloads) |
