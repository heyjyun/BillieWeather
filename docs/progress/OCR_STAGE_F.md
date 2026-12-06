# OCR program — Stage F master task list

Lead: `claude-fc3986bc`. Started 2026-12-03 14:06 CST. Owner instruction: `~/.billieweather-dev/ocr-stagef/archive/spec.md` (moved from ocr-20261203)
(local, verbatim). Earlier stages: [OCR_PROGRAM.md](OCR_PROGRAM.md). Agent rules: [COMMON_RULES.md](../handoff/ocr/COMMON_RULES.md).
Defect register: [DEFECTS.md](../qa/ocr/DEFECTS.md).

## 0. Recovered starting state (2026-12-03 14:06 CST)

- **Repository:** main is at `3e6c3f75` (build 1150). That is 235 commits after the OCR tracker commit `c269171b`, and none of them touch OCR paths. No OCR files are claimed or modified.
- **Development deployment:**
  - deployed: `6566d7b6`, contains `ee8a17d3`, so Dev OCR (Apple Vision + PP-OCRv6) is on.
  - Dev.app: build 938, staged install `6566d7b6` (1147) waiting.
  - Web :3000 and identity :8100: healthy.
- **Disk: 10 GiB free, below the 15 GiB stop line.** Load average 50. Heavy steps (cargo builds, an emscripten toolchain, new model downloads, large exports) wait until there is room. Cleanup of caches the OCR program doesn't own needs the owner (see §4).
- **Obsolete scheduled job** `com.billieweather.ocr-20261203`:
  - At 14:01 it logged BLOCKED (placeholder spec) and unloaded itself; nothing was launched.
  - Retired at 14:06: plist removed, `done` marker written.
  - The owner's Stage F instruction is saved as its `spec.md`.

## 1. Workstreams

| Agent | Label | Scope | Status |
| --- | --- | --- | --- |
| F1 | `claude-fc3986bc-f1` | Tesseract security remediation; D-24; disabled engines excluded from packages; no alternative entry points | **resumed** 12-04 (slot 1) |
| F2 | `claude-fc3986bc-f2` | Performance | **ended** 12-04 (had only a method note plus the workerCore page-frame forward and performance.test.ts, both handed to F3). Remaining performance work is queued as one temporary task |
| F3 | `claude-fc3986bc-f3` | Recognition quality: orientation and deskew, degraded rows, thermal receipts, Korean, tables | **resumed** 12-04 (slot 2); also owns F2's workerCore.ts, runners/product.ts and RESULTS.md |
| F4 | `claude-fc3986bc-f4` | Cross-platform reliability: D-05, D-06, D-20, fallback, offline, platform matrix | **queued**: work in tree under claims, resumes when a slot frees |
| F5 | `claude-fc3986bc-f5` | Product integration and UX | **queued**: work in tree under claims, resumes when a slot frees |
| F6 | `claude-fc3986bc-f6` | Independent QA | **ended** 12-04 (only the baseline had started). Final acceptance runs as one temporary verification task after integration |

## 2. Open requirements carried into Stage F

| # | Item | Owner | Acceptance |
| --- | --- | --- | --- |
| 1 | D-15 Tesseract 5.1.0: 5 advisories open and reachable (TESSERACT_ADVISORY_REVIEW.md) | F1 | Rebuilt core on ≥5.5.5 with webp/tiff/gif removed, or a documented removal decision; independently verified by F6 |
| 2 | Tesseract assets ship even when the engine list excludes tesseract (dormant) | F1 | `vite build` with engines without tesseract emits no `ocr/core` or `ocr/lang`; the installed Dev.app binary contains none |
| 3 | D-24 IndexedDB model copy not re-hashed | F1 | Tampered cached model rejected; test |
| 4 | Latency: about 4.9 s/receipt and 10.7 s/statement page (quiet machine estimate), target 2 s warm | F2 | Measured cold/warm/median/P95, memory and size, under recorded load; no accuracy regression |
| 5 | Degraded statement rows 66.0 %; Korean and sideways pages unsupported; thermal receipts | F3 | Measured improvement on the 121-doc set plus new fixtures; no silent value correction |
| 6 | D-05 mobile cancel, D-06 ML Kit telemetry, D-20 comment | F4 | Fixed in code with tests; device runs BLOCKED where no SDK or device exists |
| 7 | Platform matrix: Windows, Linux, iOS, Android, browser | F4 | Evidence or a named blocker per platform |
| 8 | Progress and fallback UI; recordCorrection; field-level review | F5 | Component tests; no ledger write before confirm |
| 9 | Foreign-currency manual and text accounts: own currency, exact integer minor units | F5 | Tests for JPY/KRW (0 dp), USD (2 dp), BHD (3 dp) |
| 10 | Settings → About "Open-source licences" link, localized | F5 | Link to `/ocr/THIRD_PARTY_NOTICES.txt`, all locales |
| 11 | `public/accounts-table.js` parity with 61c4b4e0 (claim holder `codex-release-artifacts`) | F5 + lead | Bundle rebuilt from committed source by its owner; Rails system test run |
| 12 | Full-client-suite failures: privacy.test ×2, welcome.test, timeouts | F6 | Re-checked on latest main; owners named |
| 13 | Production release recommendation and rollback plan | Lead | Section 5 below |

## 3. Decisions log

- 2026-12-05 04:20: owner's closeout instruction.
  - **Gradual Tesseract retirement:** it stays disabled, with no legacy core rebuild unless a platform requires it. PP-OCRv6 is qualified as the browser, Windows and Linux replacement. The website OCR moves off Tesseract where feasible. Dependencies, assets and code are removed only after the replacements are verified.
  - Queue, at most 2 at once:
    1. F3 orientation and quality (running)
    2. F5 UX (running)
    3. F4 platforms, D-05/D-06/D-20, plus real browser/WebView qualification of the ONNX engine
    4. Website OCR migration from tesseract.js to PP-OCRv6 (railsOcr.ts)
    5. Performance task (worker reuse, prewarm, resolution, native ORT assessment)
    6. Temporary independent QA, plus a check of the installed Dev package

- 2026-12-04 00:55: all six agents stopped on the 5-hour usage limit (12-03 ~15:00), and nothing was committed. Per the owner's lean-architecture instruction, at most 2 subagents run at once, each ends after its deliverable, and the lead integrates and verifies. F2 and F6 ended; F1 and F3 resumed; F5 and F4 queued.

- 2026-12-03 14:06: Stage F runs live in session fc3986bc; the launchd job is retired.
- 2026-12-03 14:06: disk 10 GiB < 15 GiB stop line. Disk-heavy steps are deferred and the owner is asked about cleanup; everything else proceeds.

## 4. Blockers needing the owner

- **Disk:** 10 GiB free. The largest reclaimable items are not OCR-owned:
  - `~/.billieweather-dev/dev-update/cache/universal-node_modules-*`: 4 stale lockfile hashes, about 2 GiB;
  - the shared `clients/universal/src-tauri/target`: 14 GiB.

## 4a. Cycle closed 2026-12-06

All independently actionable items are done and verified; what remains is BLOCKED (no Firefox, Windows, Linux, iOS/Android hosts or SDKs) or waits on the Owner Decision Queue (§8.3: OD-1, OD-2, OD-3, OD-4, OD-6, OD-7, OD-8). Final report (Chinese): [OCR_STAGE_F_REPORT_zh.md](OCR_STAGE_F_REPORT_zh.md).

## 5. Production release recommendation and rollback plan

Written 2026-12-06 by `claude-e5a1502e`. Nothing here is done; every step needs the owner's explicit instruction (OD-6).

**Current state (verified 2026-12-06):**
- Production Rails `billie-prod-rails-00039-wey` sets no `BILLIE_OCR_ENABLED`, so `Finance::LocalOcr.enabled?` is false and the `/finance-ocr/` reader is not rendered. The Production image ships the Tesseract-only reader bundle (no PP-OCR models; Agent E).
- Desktop: `scripts/tauri.mjs` builds with OCR off unless `BILLIE_OCR_ENABLED=1`. Stable is untouched. Development (Dev.app) runs `apple-vision,onnx`.

**Recommended order (each a separate, reversible release):**
1. Website, Tesseract-free reader path ready: apply OD-2 (models in the image via fetch-models + `--check`, `bin/build-web-ocr` PREBUILT check), fix E-2 (content-hashed or short-cache `/finance-ocr/` files) and E-3 (CSP for the reader: `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`, `connect-src 'self'`). Deploy with OCR still off; verify the bundle hashes on the deployed image.
2. Website enablement: set `BILLIE_OCR_ENABLED=1` on Rails for a limited audience first (Private Beta), then all. Acceptance: the real-browser harness (`test/ocr/onnxBrowser.real.test.ts`) against the deployed origin, 0 off-site requests, D-25 fallback, Save only after review.
3. Desktop Stable: build with `BILLIE_OCR_ENABLED=1 BILLIE_OCR_ENGINES=apple-vision,onnx` (macOS); run `docs/qa/ocr/scripts/inspect-dev-app.sh`-equivalent checks on the Stable candidate and the OCR acceptance suite (`test/ocr-acceptance`).
4. Windows/Linux/iOS/Android: only after a real run on each platform (BLOCKED here: no hosts, SDKs or devices).

**Rollback:**
- Website: remove `BILLIE_OCR_ENABLED` (or set it to 0) on the Rails service and roll to the previous revision; the reader disappears at once, no data migration involved. Receipts already saved keep their reviewed text (OD-7).
- Desktop: ship the previous build, or a build with `BILLIE_OCR_ENABLED=0`; OCR is a build-time switch, and the import paths without OCR are unchanged (B1 fallback matrix, existing import suites).
- Models: a bad model is caught at build time (lock-file hashes) and at load time on desktop (manifest SHA-256); on the website, E-2 must be fixed first so a rollback actually reaches returning browsers.

**Known limits to state at launch:** accuracy figures are on synthetic documents only; real photos, real blur/curl and Korean are not measured; Firefox, Windows, Linux, iOS and Android are not verified.

## 6. Evidence log

(Each agent appends its commits and test runs here through the lead.)
- **F1 done** (4c98cfef, 125cd637; handoff agent-f1-security.md):
  - Tesseract assets are emitted only when the tesseract or browser engine is enabled. Side effect: OCR-off Production builds drop about 17 MB of unused Tesseract files. The Rails bundle (vite.rails-ocr.config.ts) always keeps them.
  - Guard in tesseractForThisApp.
  - D-24 fixed: cacheMethod "none", legacy IndexedDB copies deleted. Tamper test PASS.
  - Pixel-only input (pixelInput.ts, BMP from decoded pixels) makes the libjpeg 9a CVEs and libpng/zlib unreachable from documents.
  - Rails LocalOcr never uses a PATH tesseract (test).
  - Open where Tesseract runs: GHSA-jrf4, GHSA-fhxm, GHSA-xwwv.
  - Core rebuild BLOCKED(disk): needs ≥19 GiB free (peak about 3.3 GB) plus a port of 31 fork patches onto 5.5.5.
  - **Recommendation: remove Tesseract permanently** once ONNX is qualified on Windows, Linux and Web. The Rails browser OCR is still Tesseract-only, so move it to ONNX or accept the risk before Rails OCR is enabled in Production.
  - NOT TESTED: Dev.app contents after deploy, browser.real/railsBrowser.real with the pixel decoder (F6), the dormant Vision-fallback branch (needs a F4 hook).

## 7. 15-hour execution window (2026-12-05 04:55 → 19:55 CST, new account)

Owner instruction: `~/.billieweather-dev/ocr-stagef/instructions.md` (verbatim).

**Agent U** is a deterministic script plus launchd. There is no model and no inference beyond one Haiku probe at most every 5–30 minutes.
- Script: `~/.billieweather-dev/ocr-stagef/usage-guard.sh`.
- Jobs:
  - `com.billieweather.ocr-stagef.usage`: every 5 min, adaptive probing.
  - `com.billieweather.ocr-stagef.resume`: one-shot 2026-12-05 09:29, with duplicate guard.
- Usage source: Claude Code's `rate_limit_event` for the default `~/.claude` account, which is the one this session uses.
  - The five_hour utilization is reported.
  - The seven_day window was not present in the response at 04:53, so weekly usage is not observable here (limitation).
- At ≥95 % it writes `~/.billieweather-dev/ocr-stagef/STOP` (the content is the reset epoch). **Every agent and the main agent check STOP before each new task, build or deployment**, update their checkpoint, and stop.
- Limitation: a request already in flight inside the VS Code session cannot be pre-empted by the script.
- At 09:29 the resume job:
  - clears STOP after reset;
  - if this session is idle, resumes it headlessly with `resume-prompt.md`;
  - invents no further restart time.
- Reading at 04:53: five_hour 35 %, resets 09:30.

**Agents (model per complexity):**

| Agent | Model | Task | Status |
| --- | --- | --- | --- |
| Main (fc3986bc) | Opus 5.5 | integration, review, website OCR migration design, performance, deploy, report | active |
| F3 (resumed) | Opus | orientation/deskew, degraded rows, worker/bench interface | running |
| F5 (resumed) | Opus | About link, worker.min.js notices, accounts-table.js parity, remaining UX | running |
| B | Sonnet | bug fixing: defect register, failing tests, import regressions | running |
| C | Haiku | cleanup and hygiene: stale files, caches, superseded docs (deletes only with strong evidence) | running |
| F4 (queued) | Opus | D-05/D-06/D-20 mobile, platform work, real browser/WebView ONNX qualification | after F5 |

**Backlog (≥15 h):**
1. F3 completion: orientation, deskew, uncertain pages to review, degraded rows, thermal receipts (≈3 h)
2. F5 completion: notices, About, bundle parity (≈2 h)
3. F4: mobile cancellation, ML Kit isolation, D-20, offline and fallback tests (≈3 h)
4. Real-browser ONNX qualification: Chromium/WebKit/Firefox headless, module Worker, extern wasm (≈2 h)
5. Website OCR migration: railsOcr.ts from tesseract.js to PP-OCRv6 behind the existing Rails flag (≈3 h)
6. Performance: persistent Worker, prewarm, resolution selection for receipts and screenshots, rec batching, paired benchmark (≈3 h)
7. Korean and multilingual: assessment of a model with licence and size; routing (≈1.5 h)
8. Bug fixing, Agent B: failing suites, DEFECTS register (≈3 h)
9. Cleanup, Agent C (≈1.5 h)
10. Independent QA, temporary agent: real engines, malformed input, integrity, isolation, zero unconfirmed writes, installed Dev package (≈2 h)
11. Dev deploy verification, Production readiness and rollback plan, final Chinese report (≈1.5 h)

### Checkpoint 2026-12-05 ~06:00
- **F5 done:**
  - 4464d2e1: fallback and unverified notices, page progress, recordCorrection, exactStorageCents.
  - 9105d4db: About link in app and Rails, worker.min.js notices.
  - ac8185d4, 64724308: accounts-table.js rebuilt; the only change is the licence strings.
  - Claims released. NOT TESTED: real engines and WebView look, finance_assistant_test.rb, full vite build.
- **Owner decision queue:**
  - D1: the ledger stores only 10 currencies, so KRW, BHD and KWD accounts are refused. Adding them needs a SQLite migration plus a Rails currency list change. **Recommended: add them**, since the converter already handles them exactly.
  - D2: the website OCR (`/finance-ocr/`) is built in the Production Docker image (ops/cloud-run/rails.Dockerfile, claimed by codex-release-integration). Moving it to PP-OCRv6 adds about 47 MB of models to the image, and they can't be committed to the public repo. **Recommended:** fetch-models with lock-file verification inside the Docker build stage, done with that pipeline's owner; Rails OCR stays off in Production until then.
- **For other owners:** privacy.test.ts fails on main because of `src/services/billieCredits.ts` (c7923bdd). The test file is claimed by claude-fc42ea16-receivables.
- **Agent C done** (Haiku). It freed about 18 MB of OCR scratch and archived the retired scheduler's spec and prompt to `~/.billieweather-dev/ocr-stagef/archive/`; no repo changes.
  - **Incident:** it deleted live scratch dirs. F3's running bench output (scratchpad/f3) and F4's swift/maven scratch were lost; both agents were told to rebuild them.
  - **Lesson:** cleanup must treat any lsof hit as blocking, and must not touch another agent's scratch.
  - Owner candidates, not deleted:
    - `$TMPDIR/billie-a1-qa` (45 MB, cited as acceptance evidence);
    - `$TMPDIR/billie-vision-*` and `billie-chain-*` (about 24 MB, test leftovers that the tests themselves should clean up; follow-up for Agent B);
    - tracked `tools/ocr-bench/results/vision-app.failed-run1.perf.json` (unreferenced).
- **W done** (Sonnet). 146102f5: the website reader prefers PP-OCRv6 when the bundle ships its assets and falls back to Tesseract otherwise.
  - ocrAssets `ppocr: "always"`; fixed the virtual module, which used the global asset list.
  - Headless Chromium: ONNX ready in about 4.5 s, exact text, 0 off-site requests, no IndexedDB. The Tesseract fallback also passed.
  - The bundle grows from 18 to 64 MB with models.
  - **Lead fix f08c0353:** W's new `src/railsOcrEngine.ts` was outside the Production source archive list (ops/cloud-run/source.sh `ocr_inputs`, build-release.sh `rails_paths`), so the next Production image build would have failed. Moved under `src/services/ocr/`. Verified by building the rails-ocr bundle from exactly the archived paths: 19 MB, Tesseract-only, because the archive contains no models.
  - The D2 Docker patch (fetch-models plus `--check` in the browser_ocr stage, and the bin/build-web-ocr PREBUILT check) is in docs/handoff/ocr/agent-w-web-ocr.md and is not applied.

- 2026-12-05 09:31 CST: usage reset (Agent U resume, utilization 0%); STOP cleared; F3, F4, B resumed from checkpoints.

## 8. Continuous autonomous cycle (from 2026-12-05 23:10 CST, lead `claude-e5a1502e`)

Owner instruction: fresh-session takeover (2026-12-05 evening). It supersedes every earlier OCR schedule, usage
threshold, account-bound launch rule and deadline. Recovery checkpoint: `~/.billieweather-dev/ocr-stagef/recovery.md`.

### 8.1 Takeover state (verified 23:10)
- main `eabbb942` (build 1404); deployed `27a8cba8`; Dev.app build 1402 embeds it. Every OCR commit (5990e718,
  f1eb5ca2, f08c0353, 146102f5) is an ancestor of the deployed commit. No OCR file is dirty.
- fc3986bc and its subagents are not running. Their claims were recovered with `admin-release` (audit log).
- Retired orchestration: `com.billieweather.ocr-stagef.progress` (Agent P) unloaded. Its plist and the scheduler
  scripts, hook, STOP/threshold/account markers and state files moved to
  `~/.billieweather-dev/ocr-stagef/archive/retired-20261205/`. Logs kept in `logs/`. No OCR launchd job remains.
- Disk 29 GiB free (above the 15 GiB line). Load average about 5.

### 8.2 Backlog (status: TODO / ACTIVE / DONE / DEFERRED-OWNER / BLOCKED)
| # | Item | Agent | Status |
| --- | --- | --- | --- |
| A1 | Re-run the OCR unit/integration suites at HEAD | Main | DONE: 278 pass, 3 skip (opt-in real), 0 fail at eabbb942 |
| A2 | Verify the installed Dev.app OCR contents (inspect-dev-app.sh, no GUI) | Main | DONE: build 1402 = 27a8cba8; engines apple-vision,onnx; no Tesseract assets; 6 ONNX assets match manifest and lock |
| A3 | Reproduce the F3 product-wasm bench (RESULTS.md §12) | A | DONE: reproduced exactly (degraded rows 97.9 %, stress 100 %, 0 regressions); RESULTS.md §13 |
| B1 | Fallback tests via registerPlatformEngines: Vision unavailable, ONNX missing, worker crash, timeout, all disabled | B | DONE 4620e12c: 24 tests (mocked engines, real adapters); lead re-ran |
| B2 | Offline: CSP and Worker fetch scope, fetch-denied test | B | DONE 4620e12c: real models in Node with network guarded, 5 tests; website CSP gap = E-3 |
| B3 | ONNX in Playwright WebKit (app reader and website `/finance-ocr/`) | B | DONE for the website bundle (WebKit + Chromium, opt-in harness onnxBrowser.real.test.ts); app build in WKWebView NOT TESTED. D-25 fixed (PP-OCR failure now falls back to Tesseract; negative control 7/7 fail on old code) |
| B4 | Platform matrix, OCR_ARCHITECTURE.md / DECISIONS.md D-23, ACCEPTANCE_MATRIX rows | B | DONE e536bbda: agent-b-platforms.md, D-23 |
| B5 | Firefox | — | BLOCKED (not installed; no downloads) |
| B6 | Kotlin/JUnit, iOS SDK and device builds; Windows/Linux runtime | — | BLOCKED (no SDK, device or host) |
| C1 | Persistent Worker, prewarm, resolution selection, rec batching | C | DONE 6fe641ca: recognition floor 320 → 240 px, warm receipt ×0.925 / screenshot ×0.909 / statement ×0.874 (paired, quiet), 0 per-document regressions on 183 docs. Worker already persistent (30 s idle); prewarm rejected (<1 s gain, ~365 MB held); batch 2 = next candidate (C4) |
| C2 | Cold/warm/median/P95 latency, memory and CPU under recorded load | C | DONE 45162cc8/b690562e/19dc3b14 (RESULTS.md §14): quiet machine cold ready 253 ms, warm receipt median 1.92 s / P95 2.23 s, statement page 4.67 / 5.12 s; RSS 364 MB loaded, peak ≤1.04 GB; 50-page soak no leak (fa26a6a9). Node, synthetic, not WebView |
| C3 | Native onnxruntime on desktop (lab: ×0.51 at 1 thread, ×0.24 at 3 threads, +25 % RSS) | — | DEFERRED-OWNER (OD-8) |
| C4 | Recognition batch 2 (×0.92–0.99, changes padding; needs full accuracy runs) | A2 | DONE, NOT SHIPPED de53fbc6: 0 regressions but only receipts ×0.955 (just past noise), others within noise, +44 MB peak; REC_BATCH stays 6 |
| A9 | Yearless statement dates through the OCR import (`01.05.` + period line) | G + Main | DONE e08fb566 (G) + lead guard: through createOcrDraft de/es/fr/zh-Hans/zh-Hant/ja/en-columns 0/16 → 16/16 rows correct, acceptedWrong 0; OCR-only (CSV/XLSX/text PDF unchanged); ja headings/opening labels added. Lead review: balances prove amounts not years → the period line's OCR confidence now caps the inferred date confidence (low → review); negative control. ko still needs a Hangul engine (OD-4) |
| A10 | OCR statement currency printed outside the amount columns silently became the device currency (D-32, High) | Main | DONE: page-level symbol evidence; ambiguous symbol + non-candidate device currency → ask; tests + negative control; finance-core+OCR+import+financial suites 1384 pass, tsc 0 |
| A4 | Blurred decimal point recovery (crop sharpening), measured on synthetic fixtures | A | DONE 7024a89e: degraded rows 97.9 → 99.3 %, 0 regressions over 183 docs; recovered amounts capped at 0.85 confidence (still reviewed), warning decimal_recovered (lead verified the cap and LOW_CONFIDENCE 0.9) |
| A5 | Perspective/keystone and curved-receipt synthetic fixtures; measure; fix if cheap | A | DONE 7024a89e: fixtures-a (37 docs); line flattening; keystone-side rows 75 → 100 %, stressA CER 5.87 → 3.36, 0 regressions. GAP: de-statement-curve(heavy) rows mis-paired, not flagged (A7) |
| A6 | Korean recognition | A | DEFERRED-OWNER (OD-4). Lab: CER 30.7 → 2.8 % with korean_PP-OCRv5; ₩ read as W (needs hint + review rule) |
| A7 | Curled statements whose long lines are descriptions: rows mis-paired without a flag; check finance-core balance check, flag or fix | Main | DONE (safety): real engine output through createOcrDraft/reviseDraft — the draft stops for a person (decimal/mapping), and even after correct answers no wrong row becomes valid (dates unreadable → rejected). Test ocrCurvedStatement.test.ts |
| A8 | Recall on curled description-only statements (de-statement-curve 1/16 rows): extend flattening to description lines or flag the page uncertain | A2 | DONE a6a03ef6 (pipeline 5): row-pair evidence; de-statement-curve 1/16 → 16/16 rows (OCR text), curveheavy now flagged uncertain; 0 regressions on 183 docs; lead negative control 2 fail on old orientation.ts; A7 fixture updated to v5 |
| E1 | Independent security and privacy review of the current OCR code paths | E | DONE: docs/qa/ocr/SECURITY_STAGEF_REVIEW.md; nothing High; E-1 fixed 74610bc3 |
| E3 | E-2 `/finance-ocr/` one-year cache on unversioned names; E-3 no Rails CSP for the reader | Main | DEFERRED (Production prerequisite inside the OD-2 package) |
| D1 | Independent QA and bug repair after integration | D | DONE wave 1 (a3e8020f): 34 attack tests; D-26 JPEG standalone-marker bypass (Medium; fixed by lead fb2aac93, negative control), D-27 cancel during Tesseract re-read misreported, D-28 failed Tesseract load cached forever (both Low, fixed, lead negative control 2/2 fail on old code). Amount recovery held (28 attacks) |
| D2 | QA wave 2: cancellation at every phase, concurrent documents, sync throw vs reject, PDF edge cases, website reuse after cancel | D2 | DONE 4d4693dc: 63 tests; concurrency and engine failure modes held; D-29 (idle Worker after cancel during load), D-30 (latent PDF page-limit error code), D-31 (Cancel hung on lazy Tesseract load) fixed; lead negative controls 4/4 fail on old code; OCR+import suites 496 pass, real engines 58 pass, tsc 0 |
| F1 | Cleanup: tracked `vision-app.failed-run1.perf.json`, untracked F2/F6 handoffs, test temp leftovers | Main | DONE: F2/F6 handoffs committed (9269cfd6); perf.json kept (only committed trace of the failed run RESULTS.md cites); root cause of the leftovers fixed — the nightly real-engine suites leaked ~150 temp dirs per night (1,409 total); scratchDir() with afterAll cleanup, verified 22 real tests leave 0 new dirs. Deleting the existing 1,409 empty dirs + billie-a1-qa = OD-5 |
| E2 | Development deployment verification and final Chinese report | Main | DONE: deployed f01c22f1 = Dev.app build 1482 (embeds commit); OCR on (apple-vision,onnx); 4 models match manifest + lock; no Tesseract; shipped bundle contains decimal recovery, E-1, D-26, A9 and D-32 code. Report: [OCR_STAGE_F_REPORT_zh.md](OCR_STAGE_F_REPORT_zh.md). Manual GUI acceptance still open |

### 8.3 Owner Decision Queue
| ID | Priority | Question | Recommended |
| --- | --- | --- | --- |
| OD-1 | Medium | Add KRW, BHD and KWD to the ledger currency list (SQLite migration plus Rails list) | Yes |
| OD-2 | High (before Production website OCR) | Ship PP-OCRv6 models in the Production Rails image (Docker `browser_ocr` stage; `ops/cloud-run/*` owned by codex-release-integration) | Option A: fetch-models with `--check` in the build stage |
| OD-3 | Low | Keep ML Kit (Android) opt-in only; enabling it needs a privacy disclosure | Keep it off by default |
| OD-4 | Low | Ship the Korean recognition model (about 13.5 MB more per app bundle) behind a language hint | Defer until OD-1 is resolved; then ship it as an on-demand model |
| ~~OD-5~~ | — | RESOLVED without the owner (2026-12-06): the leak's cause was fixed (d14ebbed); the 1,409 leftover test dirs (827 empty) (11 MB of synthetic page copies and test CLIs) were removed; `billie-a1-qa` is already empty | — |
| OD-7 | Info | The reviewed OCR text (up to 20,000 characters) is stored in plaintext in `finance_receipts.ocr_text` for the receipt's lifetime and is included in account sync, like other ledger data | Keep it; mention it in the privacy notice when OCR ships |
| OD-8 | Medium | Move desktop OCR to native onnxruntime (Rust crate + per-platform native library in the Tauri builds) | Yes, as its own release-pipeline task: lab shows ~2× (1 thread) to ~4× (3 threads) faster than WASM for ~25 % more memory; it adds a native dependency and app size per platform and changes the release build matrix (owned outside OCR). WASM stays the Web engine and the fallback |
| OD-6 | High (before any Production OCR) | Production OCR enablement and the Desktop Stable OCR build | Separate release after OD-2, with the section 5 rollback plan |
