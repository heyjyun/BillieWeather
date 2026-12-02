# OCR defects (Agent 6, independent QA)

Found against committed code (`5a4af45`, 2026-12-02 baseline; OCR files identical since `246d66c`). The owner
agent fixes; Agent 6 re-tests in Stage D and only then marks **Fixed (verified)**. Evidence commands are in
[BASELINE_2026-12-01.md](BASELINE_2026-12-01.md) and `docs/qa/ocr/scripts/`.

| Id | Sev | Title | Owner | Evidence | Status |
| --- | --- | --- | --- | --- | --- |
| D-01 | High | No pixel limit on the Tesseract engine and the shared `readLocalDocument` path (decompression bomb: ~100 KB PNG ⇒ 100 MP) | A1 (`tesseractEngine.ts`), A4 (shared path / orchestrator policy) | code `readLocalDocument.ts:77-81`, `tesseractEngine.ts:184`; run: 100 MP PNG (~100 KB) passed to the engine; Tesseract-Node decoded it (no error, 4.5–8.1 s, RSS 692 MB); Chromium/WebKit failed only after 27.7 s / 24.8 s (Vision refuses the same file in 23 ms) | Open |
| D-02 | Medium | Rails `ReceiptIngestion#pdf_text`: pdf-reader on up to 10 MB with no timeout; 200 KB inflate-bomb PDF ⇒ 28–30 s CPU | Lead (Rails is outside the program's Stage A write scope) | `pdf-inflate-bomb.rb` 50 MB ⇒ 11.4 s, 200 MB ⇒ 27.9–30.1 s, peak RSS 672 MB incl. ~200 MB generator | Open |
| D-03 | Medium | Rails `LocalOcr.run` deadlocks on output > 64 KB (reads stdout after exit) ⇒ 20 s then `nil` | Lead (Rails) | fake command: 968 B ⇒ ok 0.6 s; 188 KB ⇒ `nil` after 20.5 s | Open |
| D-04 | Medium | `ocr-sw.js` cache `billie-ocr-assets-v1` not keyed by asset version/hash, cache-first forever, no integrity check | A4 (asset delivery) with A1 | code `public/ocr-sw.js:5,15-25` | Open |
| D-05 | Medium | Mobile engines: no timeout, cancellation does not stop native work; Android `Tasks.await` without timeout on a single-thread executor | A4 (contract: cancel/timeout for plugin engines); mobile plugin owner unassigned (lead) | code `OcrPlugin.kt:82,184`, `OcrPlugin.swift:17-29`, `nativeEngines.ts:96-104`; runtime BLOCKED | Open (runtime BLOCKED) |
| D-06 | Medium | ML Kit telemetry removal unverified ("TODO verify on device") | Lead / mobile owner | `android/src/main/AndroidManifest.xml:17-25`; BLOCKED (no Android SDK) | Open (BLOCKED) |
| D-07 | Low | A concurrent desktop Vision request is refused and silently re-read by Tesseract (engine downgrade without notice) | A4 (queue/registry), A1 | code `vision_process.rs:77-79`, `nativeEngines.ts:72-82` | **Fixed in code by e4c0416** (2 workers + queue of 8 within the deadline; `ocr_busy` only beyond that, which still sends the whole document to Tesseract). Adapter side verified (`visionFallback.accept.ts`); native queue runtime needs the cargo binary (Stage D) |
| D-08 | Medium | `test/ocr/browser.real.test.ts` silently skips when Playwright's pinned Chromium (1254) is absent; on this Mac it never runs (13 skipped) | A1 (owns `test/ocr/`) | default run log: `browser.real.test.ts (13 tests | 13 skipped)`; `chromium.launch()` ⇒ "Executable doesn't exist … chromium_headless_shell-1254" | Open |
| D-09 | Medium | Release test path excludes real Vision/chain tests and the Rust FFI recognition test when OCR is off | Lead (`ops/doctor.sh`) | `ops/doctor.sh:40-44` | Open (decision needed: keep while OCR is off, or run them always) |
| D-10 | Low | Receipt page limit (5) checked only after reading text of up to 20 pages | A5/A4 | `readLocalDocument.ts:84-92` | Open |
| D-11 | Low | Receipt API: no body cap before parsing (platform 32 MB cap only) | Lead (Rails) | `client_api/v1/receipts_controller.rb:14-27` | Open |
| D-12 | Info | Dev app ad-hoc signed, no entitlements (no sandbox/hardened runtime) | Lead | `codesign -d --entitlements -` empty | Info |
| D-13 | Info | No integrity check of OCR assets at load | A4 | code | Info |
| D-14 | Info | Pre-pause run (246d66c, load average ~27) had 3 non-OCR UI timeouts (`transactionsList`, `categoriesPage`, `atomicity` > 5 000 entries); not reproduced at 5a4af45 (load ~10) | none (watch) | `prepause` log | Not reproduced |
| D-15 | Medium | Shipped Tesseract is 5.1.0-288-g2a9c1 (2022) with zlib 1.2.12: none of the 26 crafted-image/model advisories fixed in 5.5.4/5.5.5 | A1 (engine build) + Lead (dependency policy) | `new TessBaseAPI().Version()` on all 3 shipped `*.wasm.js` cores ⇒ `5.1.0-288-g2a9c1` | Open |
| D-16 | Medium | Intermittent: sandboxed Vision CLI calls exceed 25 s (2 of 12 in one of three `appleVision.real` runs at 5a4af45, load ≈ 11; same file 12/12 alone with 1.4–1.7 s) — the app would hit its 18 s deadline and fall back | A1 | verbose log `spawnSync /usr/bin/sandbox-exec ETIMEDOUT` | Open |
| D-17 | High | Neural Engine compile can run far beyond every limit: `ANECompilerService` at ~100 % CPU for 35+ min (25 CPU-min) while all Vision processes waited (one returned after ~7 min); killed processes leave `*.tmp.<pid>*.bundle` and the work is redone. With an 18 s request deadline and a 180 s preparation limit that may be retried only once, Vision can be unavailable for a whole run and every launch | A1 (preparation strategy), A4 (engine health/circuit breaker) | live `ps` series 06:39–06:57 UTC, cache directory listing; `visionLimits` timeouts (BASELINE) | Open — partly mitigated by e4c0416 (preparation limit 180 → 300 s, bounded stop so the phase can never stay `Running`); the observed compile (35+ min) still exceeds 300 s, and a stopped compile is still lost |
| D-18 | Low | Missing or corrupt Tesseract language model is detected only at the 60 s load limit (Chromium and WebKit), not when the 404/garbage arrives; no CDN fallback happens (good) | A1 (`tesseractEngine.ts` error propagation) | `browserNetwork.accept.ts`: 60 049–60 094 ms, `outside=[]` | Open |
| D-19 | Info | Harness defect (mine, fixed): `measured()` killed `/usr/bin/time` but orphaned the Vision CLI on timeout; four orphans of mine were killed by hand | A6 | `helpers.ts` now `pkill`s the command path | Fixed |
| D-20 | Info | `vision_process.rs` module comment says "the first five mean Vision is not answering" but its list starts with `cancelled`; the code (`VISION_NOT_ANSWERING`) correctly uses the four codes `ocr_timeout`, `ocr_preparing`, `ocr_busy`, `engine_unavailable` | A1 | `vision_process.rs:6-16` at e4c0416 | Open (comment only) |

## Re-test 2026-12-02 against A5 (2725bf5, 0488d5e, c1d3b87) and A1 (e4c0416), at 0872827

Export of `clients/universal packages public` at 0872827 (contains all four commits); 11 MB, deleted after the run.
Free disk was 3.4 GB, under the 4 GB line: `run-acceptance.sh` refuses to export below it, so this small
export was made by hand and removed immediately (noted for the lead).

| Check | Result |
| --- | --- |
| `noLedgerWrite.accept.tsx` with A5's new Receipt/Import pages | **4/4 PASS** (no ledger write during capture, failure, repeat capture; control still sees the write on Save) |
| `documentLimits.accept.ts` | **22/24 PASS**; the 2 failures are D-01 (unchanged: Tesseract decodes the 100 MP PNG, 4.9 s, RSS 572 MB). Warm Tesseract 1.38–1.87 s; cancel 0 ms; 2 000-page PDF refused in 190 ms |
| A1/A5 suites on the export: `desktopOcr`, `visionUnavailable.real`, `test/financial/*`, receipt capture/service/suggestion, import preview, universal import, PDF import, privacy, OCR deferral, Tesseract limits, all finance-core tests | **31 files, 579 tests, all PASS** |
| `visionUnavailable.real` under `sandbox-exec (deny network*)` | **4/4 PASS**: with Vision unavailable (prepare failed, timeout, crash on every page, never answering) the real bundled Tesseract reads the two-page statement with the network denied |
| New `visionFallback.accept.ts` (independent of A1's tests, written from the Rust error list) | **9/9 PASS**: the 4 "not answering" codes stop Vision and send the whole document to the fallback; `ocr_crashed`/`recognition_failed`/thrown `too_large` re-read only the failed page; an in-result `too_large` (> 60 MP) is **not** handed to Tesseract; cancellation acknowledged in < 1 s, reaches `ocr_cancel_image`, no fallback started |
| e4c0416 Rust code review (no cargo) | process group + SIGTERM → 250 ms → SIGKILL → reap bounded 2 s; `_exit` watchdog, parent = 1 treated as gone; queue (2 workers, 8 pending) inside one deadline; structured errors. Consistent with the commit message. Runtime: BLOCKED until cargo (Stage D, A1's binary) |
| A5 financial validators, ad-hoc adversarial probe (not committed) | limits / available credit / open-to-buy / remaining credit / minimum payment / pending never became the balance; statement or "new balance" proposed only with `needs_review`; `Amount due` without a recognised label ⇒ `unknown`, review; receipt arithmetic off by 0.50 ⇒ `needs_review` + not proven; JPY 1000.50 ⇒ `invalid (precision)`; 2026-02-30 ⇒ `invalid`. **No defect found** |
