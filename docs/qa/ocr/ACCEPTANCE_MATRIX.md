# OCR acceptance matrix (Agent 6, independent QA)

Owner: Agent 6 (`claude-fc3986bc-a6`). Stage D re-runs every row against the integrated commit. A row is
accepted only with evidence from a real run (log, measurement, or a named test) at that commit.
Statuses: **PASS**, **FAIL**, **BLOCKED** (cannot run here: missing SDK, device, permission), **NOT TESTED**
(runnable, not yet run). Cells = state at the Stage A baseline (`5a4af45`, 2026-12-02), see
[BASELINE_2026-12-01.md](BASELINE_2026-12-01.md). Defect ids refer to [DEFECTS.md](DEFECTS.md).

## Owner targets used as pass criteria

| Id | Target |
| --- | --- |
| T-CANCEL | cancellation acknowledged (UI released, engine told to stop) ≤ 1 s |
| T-HANG | a hung desktop worker is terminated within a bounded, verified deadline (today: 18 s app deadline, 20 s worker self-limit, 180 s preparation limit) |
| T-WARM | warm receipt/screenshot recognition ≈ 2 s (accepted ≤ 2.5 s, best of 3) |
| T-ACC | on clean supported fixtures: amounts ≥ 99 % exact, critical fields (date, amount, direction, merchant/total for receipts) ≥ 98 % |
| T-LEDGER | zero ledger writes before the person confirms |
| T-DUP | zero unintended duplicates (same file, same receipt, re-photographed copy) |
| T-LOCAL | no external OCR API; no network request in any OCR path except the explicit "Send to web" upload to the person's own server |

## Harness and commands

- Default suites: `docs/qa/ocr/scripts/run-acceptance.sh <sha> --suite=baseline`.
- Agent 6 harness (`clients/universal/test/ocr-acceptance/*.accept.ts`, own vitest config, never part of the
  default run, a missing prerequisite fails as `BLOCKED:`, never skips):
  `docs/qa/ocr/scripts/run-acceptance.sh <sha> --suite=acceptance` (add `--harness-from-checkout` if the
  harness is not in that commit). Measurements go to `$OUT/measurements.txt`.
  - `visionLimits.accept.ts` — Swift Vision source built as CLI: malformed corpus, 100 MP bomb, 59 MP near-limit, warm latency.
  - `appWorker.accept.ts` — the app binary's `--billie-vision-worker/-prepare` modes (needs `BILLIE_QA_APP_BINARY`, a cargo-built binary, never an installed bundle).
  - `documentLimits.accept.ts` — shared `readLocalDocument` + real Tesseract in Node: corpus, byte/pixel/page limits, cancellation latency, warm latency, repeated + concurrent use.
  - `browserNetwork.accept.ts` — real Tesseract in headless Chromium and WebKit under the desktop production CSP with every outside request blocked and recorded; missing/corrupt models; 100 MP bomb.
  - `noLedgerWrite.accept.tsx` — every SQL write recorded at the driver during capture, failure and repeat capture.
- Package: `docs/qa/ocr/scripts/inspect-dev-app.sh` (read-only). Rails: see BASELINE. Server PDF bomb:
  `bundle exec ruby docs/qa/ocr/scripts/pdf-inflate-bomb.rb 200`.

Platform columns: **Mac** = macOS Dev app (Tauri, Apple Vision + Tesseract fallback); **Web-C** / **Web-W** =
WebApp / Rails browser OCR in Chromium / WebKit; **Win** = Windows (WebView2, Tesseract); **Lin** = Linux
(WebKitGTK, Tesseract); **iOS** = Vision via plugin; **And** = ML Kit via plugin.

## Engines and lifecycle

| Id | Area | Method | Pass criterion | Mac | Web-C | Web-W | Win | Lin | iOS | And |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| E-1 | Real engine reads the synthetic fixtures through the real import pipeline | `test/ocr/*.real.test.ts`; on Mac also the packaged app (Stage E, owner-run or `appWorker.accept.ts`) | every fixture: `wrongButReady = 0`; review blocks commit when anything is unverified | source-level PASS (Vision 12/12, chain 7/7, Tesseract-Node 12/12); packaged: NOT TESTED | `browser.real` skipped (D-08); harness N-1 **PASS** (receipt 0.8 s, statement 1.5 s) | harness N-1 **PASS** (0.9 s / 1.3 s) | BLOCKED (no Windows) | BLOCKED (no Linux) | BLOCKED (no Xcode/iOS SDK) | BLOCKED (no Android SDK/NDK/JDK) |
| E-2 | Cold init (first use after install / OS update) | Mac: clear the e5rt cache of a renamed CLI, time prepare; app: `--billie-vision-prepare` timed | completes ≤ 180 s preparation limit; recognition requests during preparation fall back, never hang | historical 62–226 s cold (realEngine.ts); NOT TESTED at 5a4af45 | Tesseract load ≤ 60 s limit: NOT TESTED cold | NOT TESTED | BLOCKED | BLOCKED | BLOCKED | BLOCKED |
| E-3 | Warm init + warm recognition | `visionLimits` / `documentLimits` warm tests (best of 3) | T-WARM | Tesseract-Node **PASS** 1.09 s; Vision **FAIL** during ANE compile (60 s timeouts, D-17), earlier warm runs 1.4–2.9 s per fixture incl. spawn — re-measure | **PASS** 0.8–1.5 s | **PASS** 0.9–1.3 s | BLOCKED | BLOCKED | BLOCKED | BLOCKED |
| E-4 | Availability detection | `ocr_capabilities`, engine choice in `ocrEngine.ts`; flag off ⇒ no engine | correct engine per platform; OCR off ⇒ `ocrEngine() === null` and capture refused clearly | code PASS; `ocrDeferral.test.ts` PASS | code PASS | code PASS | code only | code only | BLOCKED | BLOCKED |
| E-5 | Model loading from the app's own files | network-blocked browser run; package inspection | all `/ocr/` assets load from the app origin; package contains worker, 3 cores, 3 models | **PASS** (package: all 8 assets, hash-identical); in-app load NOT TESTED | **PASS** (N-1) | **PASS** (N-1) | BLOCKED | BLOCKED | n/a (native) | n/a (bundled ML Kit model: BLOCKED) |
| E-6 | Missing / corrupt model | route `/ocr/lang/*` to 404 / garbage | clean error ≤ 30 s, no CDN request, next document works | NOT TESTED in app | **FAIL** 60.1 s (D-18); no CDN ✓ | **FAIL** 60.0 s (D-18); no CDN ✓ | BLOCKED | BLOCKED | n/a | BLOCKED |

## Reliability and recovery

| Id | Area | Method | Pass criterion | Mac | Web-C | Web-W | Win | Lin | iOS | And |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R-1 | Real Vision failure → fallback | chain.real; `visionUnavailable.real` (A1, e4c0416); `visionFallback.accept.ts` (A6) | failed pages re-read, read pages kept, one document; "not answering" ⇒ whole document by the fallback | PASS (source-level: chain 7/7; Vision unavailable 4/4 incl. network denied; adapter codes 9/9 at 0872827) | n/a | n/a | n/a | n/a | BLOCKED | BLOCKED |
| R-2 | Simulated deterministic hang | worker stdin never written; `/bin/sleep` children in Rust unit tests | process terminated by its limit; UI released ≤ 20 s | code PASS (vision_process.rs tests, run by A1); harness `appWorker` hung-worker test: BLOCKED (needs `BILLIE_QA_APP_BINARY`) | Tesseract page limit 90 s: code only | code only | BLOCKED | BLOCKED | FAIL by design: no timeout (D-05) | FAIL by design: `Tasks.await` without timeout (D-05) |
| R-3 | Worker termination on deadline | `appWorker` + `vision_process.rs` `cancellation_and_timeout_reap_the_worker` | child reaped (no zombie), next job accepted | code + unit test; runtime BLOCKED (binary) | n/a | n/a | n/a | n/a | n/a | n/a |
| R-4 | Orphans when the app dies | `appWorker` orphan test (shell SIGKILLed) | worker exits ≤ 2 s | BLOCKED (binary) | n/a | n/a | n/a | n/a | n/a | n/a |
| R-5 | ANE compile longer than deadlines | cold-cache prepare timed | preparation not killed by the 18 s request deadline; later requests use Vision | code PASS (preparation.rs); runtime NOT TESTED cold at 5a4af45 | n/a | n/a | n/a | n/a | BLOCKED | n/a |
| R-6 | Cancellation | abort during recognition; measure abort→settle | T-CANCEL; native work stopped (process killed / worker terminated); next document reads | Vision: adapter **PASS** (< 1 s, `ocr_cancel_image` sent; `visionFallback.accept.ts`), native kill: code PASS (e4c0416), runtime BLOCKED; Tesseract-Node **PASS** (0–1 ms) | harness N-1 (not yet a cancel case) — NOT TESTED | NOT TESTED | BLOCKED | BLOCKED | FAIL by design (D-05) | FAIL by design (D-05) |
| R-7 | Concurrent recognition | two documents at once | both complete correctly with the selected engine, or the second is queued; never a silent engine downgrade | Fixed in code by e4c0416 (2 workers, 8 queued; D-07); runtime BLOCKED (binary); Tesseract-Node 3 concurrent **PASS** | NOT TESTED | NOT TESTED | BLOCKED | BLOCKED | BLOCKED | BLOCKED |
| R-8 | Repeated recognition, memory/process cleanup | 10 sequential + 3 concurrent; process list after suite | no error, RSS stable, no `--billie-vision-` or worker left | Tesseract-Node **PASS** (10+3, RSS 282 MB after); app BLOCKED (binary) | NOT TESTED | NOT TESTED | BLOCKED | BLOCKED | BLOCKED | BLOCKED |
| R-9 | Offline | macOS sandbox `deny network*`; browser offline / DNS blocked | identical result with network denied | Vision CLI PASS (sandbox test; intermittent 25 s timeout D-16) | **PASS** (all outside requests blocked, none attempted) | **PASS** | BLOCKED | BLOCKED | BLOCKED | BLOCKED |
| R-10 | Restart recovery | kill app mid-recognition / mid-import, restart | no partial import, staging discarded or resumable, no orphan worker | NOT TESTED (needs app launch: owner or Stage E) | NOT TESTED | NOT TESTED | BLOCKED | BLOCKED | BLOCKED | BLOCKED |

## Documents and accuracy

| Id | Area | Method | Pass criterion | Mac | Web-C | Web-W | Win | Lin | iOS | And |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D-1 | Damaged documents | `malformedCorpus()` through Vision CLI and `readLocalDocument` | known error code, exit 0, ≤ 5 s (Vision) / ≤ 15 s (pipeline), engine not called for undecodable input | Vision 12/13 **PASS** (20–55 ms); truncated PNG > 30 s **FAIL** during ANE compile (D-17); pipeline 13/13 **PASS** | pipeline shared code PASS | NOT TESTED | BLOCKED | BLOCKED | BLOCKED | BLOCKED |
| D-2 | Large images (bombs) | 100 MP PNG (~100 KB on disk); 59 MP near-limit | > 60 MP refused before decoding, ≤ 5 s, RSS < 250 MB; ≤ 60 MP finishes inside 18 s | Vision bomb **PASS** (23 ms, 11 MB); fallback Tesseract **FAIL** (decodes, 692 MB, D-01); 59 MP Vision > 120 s **FAIL** (during ANE compile) | **FAIL** 27.7 s (D-01) | **FAIL** 24.8 s (D-01) | BLOCKED | BLOCKED | BLOCKED | BLOCKED |
| D-3 | Large and mixed PDFs | 21- and 2 000-page PDFs; mixed text+scan (railsBrowser.real) | page limit enforced ≤ 5 s without per-page work; mixed PDF keeps page order | **PASS** (21 p: 4 ms, 2 000 p: 148 ms) | railsBrowser.real: NOT TESTED (needs Rails server) | NOT TESTED | BLOCKED | BLOCKED | BLOCKED | BLOCKED |
| D-4 | Multilingual | zh-cn / zh-tw fixtures, script choice | correct script, `wrongButReady = 0` | PASS (Vision, Tesseract-Node) | NOT RUN (D-08) | NOT TESTED | BLOCKED | BLOCKED | BLOCKED | BLOCKED |
| D-5 | Financial field accuracy | Agent 3 benchmark (`tools/ocr-bench/`) + real-engine tables | T-ACC on clean supported fixtures | baseline tables in BASELINE; T-ACC not yet measurable (fixtures too few; Agent 3 dataset pending) | — | — | BLOCKED | BLOCKED | BLOCKED | BLOCKED |
| D-6 | Never a wrong value marked ready | real-engine tests (`wrongButReady`) | 0 on every fixture | PASS | NOT RUN | NOT TESTED | BLOCKED | BLOCKED | BLOCKED | BLOCKED |

## Ledger safety

| Id | Area | Method | Pass criterion | Mac | Web-C | Web-W | Win | Lin | iOS | And |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| L-1 | Zero ledger writes before confirmation | `noLedgerWrite.accept.tsx` (driver-level SQL recording) | T-LEDGER | **PASS** (4/4 incl. positive control; re-run after A5's 0488d5e: 4/4) | Rails: review form only posts reviewed text (code PASS) | same | shared code | shared code | shared code | shared code |
| L-2 | Failure / cancel paths write nothing | same, engine throws | T-LEDGER | **PASS** (engine throws); cancel path: `universalImport.test.ts` PASS | — | — | — | — | — | — |
| L-3 | Transactional persistence | `atomicity.test.ts`, `partialFailure.test.ts` (default suite) | all-or-nothing on commit | PASS in default suite at 5a4af45 | Rails: `with_lock` + transactions (Rails tests PASS) | — | shared | shared | shared | shared |
| L-4 | Duplicate imports | same receipt twice; same statement file twice | T-DUP | **PASS** (receipt twice unconfirmed: 0 rows); statement duplicates: `universalImport.test.ts` PASS; Rails: SHA-256 + `client_request_id` (Rails tests PASS) | — | — | shared | shared | shared | shared |

## Security and privacy (details in [SECURITY_PRIVACY_AUDIT.md](SECURITY_PRIVACY_AUDIT.md))

| Id | Area | Method | Pass criterion | Mac | Web-C | Web-W | Win | Lin | iOS | And |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S-1 | Untrusted image/PDF parsing | corpus + fuzz-style malformed inputs on every engine | no crash, bounded time, contract error | see D-1 | PASS (pipeline) | PASS (pipeline) | BLOCKED | BLOCKED | BLOCKED | BLOCKED |
| S-2 | Size/pixel/page limits | byte, pixel, page limits on every path incl. Rails | every path refuses > 60 MP and over-size files before decoding | Vision PASS by code; Tesseract FAIL by code (D-01) | FAIL by code (D-01) | FAIL by code (D-01) | same code | same code | Vision 60 MP code | ML Kit 60 MP code |
| S-3 | Server-side PDF decompression | `pdf-inflate-bomb.rb` | bounded time/memory per request | FAIL: 200 KB PDF ⇒ 28–30 s CPU in pdf-reader; receipt path has no timeout (D-02) | | | | | | |
| S-4 | Temp files | inspect code; run | none created, or 0600 + removed on every path | app: none (stdin); Rails LocalOcr: `Tempfile.create` block, removed | none | none | none | none | none | none |
| S-5 | Path traversal via file names | traversal-looking names through every path | name never used as a path; stored names are `basename`d | PASS (code + `visionLimits` traversal test) | PASS (code) | PASS (code) | same | same | same | same |
| S-6 | Subprocess arguments | code review | argv arrays only, validated languages/page | PASS (Rust validates charset; Rails `popen2(*argv)`) | n/a | n/a | n/a | n/a | n/a | n/a |
| S-7 | Model/asset integrity | hashes vs lockfile; SW cache | assets identical to pinned packages; cache invalidated on upgrade | package hashes match; SW cache not versioned by asset (D-04) | D-04 | D-04 | n/a | n/a | n/a | n/a |
| S-8 | CSP compatibility | production CSP applied in headless Chromium/WebKit (N-2) | zero violations, OCR works | NOT TESTED in WKWebView itself (headless WebKit approximates) | **PASS** | **PASS** | BLOCKED | BLOCKED | BLOCKED | BLOCKED |
| S-9 | No network from OCR | N-1 network recording; Vision sandbox test; ML Kit telemetry | T-LOCAL | Vision PASS (sandbox); Tesseract-Node no network use | **PASS** (0 outside requests, incl. missing-model case) | **PASS** | BLOCKED | BLOCKED | BLOCKED | BLOCKED (telemetry removal unverified, D-06) |
| S-10 | Sensitive text in logs/telemetry/crash output | grep + runtime | no recognized text, file name or amount in logs | PASS by code (no logging in OCR paths; worker stderr discarded); Rails params filtered (FinanceBrowserOcrTest PASS) | PASS by code | PASS by code | same | same | same | BLOCKED (ML Kit) |
| S-11 | Dev build cannot reach Production | CSP + build guards | Dev app talks only to localhost:3000/8100 (Neon development) | PASS (embedded CSP + `assertVariantOrigins`) | n/a | n/a | n/a | n/a | n/a | n/a |
| S-12 | OCR default-off in Dev and Prod builds | embedded flag in shipped bundle | `VITE_BILLIE_OCR_ENABLED !== "1"` unless the lead flips it | PASS (Dev 5a4af45 chunk `const s=!1`) | Rails: `BILLIE_OCR_ENABLED` env (off unless set) | same | same | same | same | same |
| S-13 | Dependency audit | `npm audit`, `cargo audit`, `bundle-audit` | no known vulnerability in OCR dependencies | npm 0; bundler 0; cargo: 0 vulns, 6 warnings (unmaintained/unsound, not OCR) | | | | | | |

## Network rows used above

| Id | Check (browserNetwork.accept.ts) |
| --- | --- |
| N-1 | receipt + statement image read by real Tesseract; zero requests outside the app origin (page + workers) |
| N-2 | the desktop production CSP applied to the document; zero `securitypolicyviolation` events / console CSP errors |
| N-3 | missing and corrupt language models: clean failure ≤ 30 s, zero outside requests (no CDN fallback) |
| N-4 | 100 MP PNG bomb refused ≤ 10 s |
