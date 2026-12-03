# OCR recovery and next-generation architecture — program tracker

Lead: `claude-fc3986bc`. Started 2026-12-01 at `main` 246d66c (Development deployed 067bab8, Stable
0.9.0 build 179 untouched). Rules for every agent: [docs/handoff/ocr/COMMON_RULES.md](../handoff/ocr/COMMON_RULES.md).

Statuses below are the lead's, updated only from evidence the agents commit. Nothing is marked done
on an agent's say-so alone; Agent 6 verifies independently in Stage D.

## Verified starting state (lead, 2026-12-01)

- OCR is off by default: `clients/universal/src/services/ocrFeature.ts` reads `VITE_BILLIE_OCR_ENABLED`,
  and `clients/universal/scripts/tauri.mjs` sets it to `BILLIE_OCR_ENABLED ?? "0"` (574b4c1, c473164).
- macOS Apple Vision already runs in a supervised child process, not only in-process FFI
  (`clients/universal/src-tauri/src/ocr/vision_process.rs`, from 8ea4c3d and d2bbe37): 18 s deadline,
  20 s worker self-limit, `kill_on_drop`. The historical "blocking FFI worker" finding is therefore
  partly out of date; what still fails is Agent 1's question.
- Fallback from Vision to Tesseract WASM is hard-coded inside the Vision adapter
  (`clients/universal/src/services/ocr/nativeEngines.ts`), with a 20 s JavaScript timeout.
- One engine per platform is chosen at start-up (`clients/universal/src/services/ocrEngine.ts`);
  there is no registry, health tracking or circuit breaker.
- Homebrew Tesseract is not installed on this Mac; the only Tesseract in the product is Tesseract.js.

## Agents, ownership and status

| Agent | Label | Scope | Owns | Handoff | Stage A status |
| --- | --- | --- | --- | --- | --- |
| Lead | `claude-fc3986bc` | coordination, shared files, flags, Development release | `docs/progress/OCR_PROGRAM.md`, `packages/finance-core/src/index.ts`, `clients/universal/vite.config.ts`, `clients/universal/scripts/tauri.mjs`, `clients/universal/package.json` | this file | running |
| 1 | `claude-fc3986bc-a1` | Vision worker reliability, Tesseract fallback | Rust and Swift OCR files, `nativeEngines.ts`, `tesseractEngine.ts`, `pdfRaster.ts`, `clients/universal/test/ocr/` | `docs/handoff/ocr/agent-1-recovery.md` | running |
| 2 | `claude-fc3986bc-a2` | open-source research, licensing | `docs/research/ocr/` | `docs/handoff/ocr/agent-2-research.md` | DONE (0f86870, f06e23c) |
| 3 | `claude-fc3986bc-a3` | benchmark lab and synthetic dataset | `tools/ocr-bench/` | `docs/handoff/ocr/agent-3-benchmark.md` | running |
| 4 | `claude-fc3986bc-a4` | engine contract, orchestrator, flags | `packages/finance-core/src/universal/ocr.ts`, `ocrEngine.ts`, `ocrFeature.ts`, `clients/universal/src/services/ocr/orchestrator/`, `docs/architecture/ocr/` | `docs/handoff/ocr/agent-4-architecture.md` | running |
| 5 | `claude-fc3986bc-a5` | financial extraction, validation, OCR UI | `packages/finance-core/src/receipt/`, new `financial/`, client pages and components for receipt, capture and import | `docs/handoff/ocr/agent-5-financial-ux.md` | running |
| 6 | `claude-fc3986bc-a6` | independent QA, security, acceptance | `docs/qa/ocr/`, `clients/universal/test/ocr-acceptance/` | `docs/handoff/ocr/agent-6-qa.md` | running |

Only Agent 1 runs `cargo` in Stage A. Rails files are read-only for this program in Stage A (other
sessions hold uncommitted changes there, including `app/services/finance/account_capture.rb`).

## Stages

| Stage | Content | Status |
| --- | --- | --- |
| A | Parallel start: recovery, research, benchmarks, contracts, workflow audit, QA baseline | in progress |
| B | Lead reviews root cause, licensing, benchmarks and contracts; selects engines | not started |
| C | Integration: reliability fixes, selected engines, orchestrator, extraction, UI | not started |
| D | Independent acceptance by Agent 6; defects fixed and re-tested | not started |
| E | Development build with qualified OCR enabled; package verified | not started |

Production activation and any Stable build are outside this program's authorization and stay off.

## Dependencies

- Engine selection (B) needs Agent 3's results and Agent 2's licensing verdicts.
- Splitting the Vision adapter's embedded fallback into two registered engines (C) needs Agent 1's
  fixes and Agent 4's orchestrator.
- Fallback and progress status in the UI (C) needs the event shape agreed between Agents 4 and 5.
- Development enablement (E) needs the granular flag names from Agent 4; the lead wires
  `vite.config.ts` and `scripts/tauri.mjs`.

## Decisions

| Date | Decision | Reason |
| --- | --- | --- |
| 2026-12-01 | Orchestration lives in TypeScript above the existing `OcrEngine` contract | every current engine (Vision via IPC, mobile plugin, Tesseract WASM) already meets there, and the WebApp has no Rust |
| 2026-12-01 | Any ONNX candidate must be proven without Python at run time before it can be selected | end users must not need a Python runtime |
| 2026-12-02 | Agent 2 complete (0f86870, f06e23c). The ONNX candidate is PP-OCRv6 small (plus korean_PP-OCRv5_mobile_rec) on ONNX Runtime, still subject to Agent 3's measurements. Surya/Indra, EasyOCR, OCRmyPDF/Ghostscript, MuPDF and VLM OCR are rejected | licensing (OpenRAIL-M revenue cap, AGPL, unverified weights), size, invented digits |
| 2026-12-02 | macOS minimum stays 11.0; any ONNX Runtime engine is gated to macOS ≥ 13.4 by capability detection, and Apple Vision + Tesseract.js remain the path below that | ORT's macOS floor; do not drop existing users for an optional engine |
| 2026-12-02 | No COOP/COEP headers for now: browser/WebView WASM OCR runs single-threaded in our own Worker; revisit only if Agent 3 shows threads are needed to meet targets | cross-origin isolation can break existing embeds and the Rails pages |
| 2026-12-02 | ML Kit is not the default Android engine while it sends usage metrics to Google; Android prefers an on-device ORT engine, and ML Kit needs a disclosure before it can be enabled | the "stays on this device" promise must be literally true |
| 2026-12-02 | Any shipped ONNX engine adds Apache-2.0 + PaddleOCR attribution and ONNX Runtime MIT + ThirdPartyNotices to the app's third-party notices | licence conditions |

## Log

- 2026-12-02: Agent 5 finished its Stage A/C first pass: 2725bf5 (financial validation, account-screenshot
  roles, statement continuity, 64 tests) and 0488d5e (shared recognition panels, document kept on
  failure, zero-ledger-write tests). Reported 1808 Vitest tests passing on the working tree; Agent 6
  re-verifies independently. Lead: c1d3b87 exports `financial` from the package barrel.
- Live defect found by Agent 5 (on the website, so already in Production, OCR flag not involved):
  `public/account-capture.mjs` reads credit-still-available as debt, `4.200,00 €` as 4.20, and misses
  labels on the line above. Assigned back to Agent 5 as the first Stage C item.

- 2026-12-02: Agent 6 Stage A complete (4267926 harness, 0872827 docs; baseline 5a4af45). 19 defects in
  docs/qa/ocr/DEFECTS.md. Highest: D-17 ANE compile ran 35+ min and stalls every Vision process; D-01 no
  pixel limit on the Tesseract/shared path (100 MP bomb); D-15 shipped Tesseract core is 5.1.0 (2022),
  missing the 5.5.4/5.5.5 advisory fixes. Owners: A1 D-01/08/15/16/17/18; A4 D-01 policy, D-04/05/07/10/13/17;
  A2 (reassigned) Rails D-02/03/11. iOS, Android, Windows, Linux and in-app runs are BLOCKED (no SDKs or
  devices; launching the app is not allowed).
- Lead decisions: D-09: real-engine tests may stay excluded from OCR-off release builds but are mandatory,
  failing rather than skipping, for any OCR-on build (wired in Stage E). D-15: accept the risk with the
  D-01 and time-limit mitigations unless A1 finds a newer core; Tesseract becomes fallback-only once an
  ONNX engine qualifies. A6 may use cargo in Stage D with A1's binary.

- 2026-12-02: Agent 6 re-test (c4a0e0d) of 2725bf5, 0488d5e, c1d3b87, e4c0416: noLedgerWrite 4/4, documentLimits
  22/24 (both D-01), 579/579 A1+A5 tests on an export, Vision-unavailable fallback 4/4 with network denied,
  new visionFallback acceptance 9/9. D-07 fixed in code (native queue awaits Stage D); D-17 partly mitigated.
- 2026-12-02: free disk fell to 3.4–3.8 GB. Lead deleted the stale build cache in
  `clients/universal/src-tauri/target/release` (last used 11-26, not used by dev-update, which builds in
  ~/.billieweather-dev/dev-update/cache); kept `release/bundle` and the binary. Free: 4.9 GB. The checkout's
  `target/debug` (11 GB) is live (Agent 1's cargo) and was not touched.

- 2026-12-02: Agent 2 fixed Rails D-02 (PDF inflate guard + 8 s receipt limit), D-03 (LocalOcr concurrent
  pipe reads, process-group kill) and D-11 (413 above ~14.3 MB receipt API bodies; the universal client already
  maps 413 to too_large, so the status stays 413) in 41fc795: 14 new tests, 188 related Rails tests green.
  Agent 5 fixed the website screenshot misreads (c20578f, 89a13cd).
- 2026-12-02 01:20: free disk 2.7 GB. 44 GB sits in three other sessions' scratchpads under
  /private/tmp/claude-501 (35628a2c 25 GB, 9b2e18d2 11 GB, d154b8cf 8 GB; last modified 11-29/11-30).
  Not ours, so not deleted; raised with the owner. Disk-growing work (cargo builds, model downloads) paused.

- 2026-12-02 01:50: owner-authorized Disk Audit & Cleanup Agent deleted 40.6 GiB of reproducible build output
  (ten cargo target dirs, node_modules, venvs) from three idle sessions' scratchpads; 64 GiB free (9f67373,
  docs/operations/DISK_CLEANUP_2026-12-02.md). Pause lifted; stop line now 15 GB; no new cargo target dirs.

- 2026-12-02: Agent 4 committed the orchestrator (d9007aa; contract v2 4e485f2): registry, selection, bounded
  queue, init/recognition deadlines, page fallback, circuit breaker, immediate cancel, local statistics,
  granular flags, onEvent, shared size policy (50 MP / 16 384 px / 25 MB; pages: receipt 5,
  screenshot 5, statement 50), Vision hold + standby Tesseract, hashed asset manifest + verifying
  service worker. 68 + 9 new tests pass. Full suite, vite build and real-engine run through the
  orchestrator are not yet verified (real run BLOCKED by D-17). Lead wired the flags and the doctor gate (ef1b2b1).
- 2026-12-02: Agent 5 Stage C: website screenshot reader generated from finance-core (c20578f, 89a13cd).
  Two regressions in that pair were fixed by d765567 and 02812ff, and the release session was told to
  ship all four together. Also ReceiptSuggestion i18n and ImportPreview field marks (def2991).
  Open: 3 account_capture_test errors (origin unknown), Ruby receipt validation for auto-link (A5 next).

- 2026-12-02 12:40: Agent 4 follow-ups done (77767d8, 1658d48c). Per-workflow gating is live for receipts and
  scanned PDFs. Production web build: manifest hashes match all 7 emitted OCR assets. Verifying service worker
  in headless Chromium: tampered asset refused (502, not cached), offline reload served from cache.
  Full Vitest on an export of b3e3e32: 1932 passed, 1 failed, 7 skipped. The failure (pdf.js workerSrc in
  browser.real) is an artefact of exports with symlinked node_modules and passes 13/13 in the checkout.
  Gap: account screenshots have no local OCR call site in the universal client (src/accounts/* is owned
  by other sessions), so the account_screenshot workflow flag has nothing to gate yet.

- 2026-12-02 12:50: Agent 5 done for this stage. ffbd11b: the account_capture_test errors were a test
  time-zone bug (UTC date vs the user's own date). 1e7f0a9: readLocalDocument enforces the shared policy (D-01,
  D-10). bb650e92: Ruby ReceiptValidator with 35 shared cases; Receipt#confident? now requires totals to reconcile,
  so the auto-link gate never links a receipt whose amounts don't add up. Rails: 126 tests, 0 failures.
  Lead accepted the Production behaviour change: a receipt with a printed tip outside its total is now suggested
  for confirmation instead of auto-linked (financial correctness over automation).

- 2026-12-02 12:55: Agent 1 done (e4c0416, 23fbcfa, 254e7d1d). Root cause of the Vision "hang": every Vision read
  makes a synchronous call to the single system ANECompilerService. While it compiles for any process
  (106–146 s cold, seen at 99 % CPU for 40+ min), every Vision client waits, and our 20 s worker limit killed
  the compile each time (43 abandoned bundles), so it never finished. Fixed: one long-lived preparation per
  run that is not killed while compiling; requests answer `ocr_preparing` in < 0.5 s while the compiler is
  busy; bounded reap; process-group kill; orphan race; queueing (2 workers, 8 queued); structured errors;
  50 MP header check; truncated PNG/JPEG refused; missing Tesseract model fails in ~90 ms instead of 60 s;
  `ocr_status`. Warm Vision: p50 0.72 s sequential, 1.01 s with 3 concurrent, 0 hangs. Tesseract completes
  with Vision unavailable and the network denied (8/8). D-15: no newer tesseract.js-core exists, so the risk
  is accepted as decided. A6 binary: $TMPDIR/billie-a1-qa/billieweather (254e7d1d). Lead released A1's claims.
- Stage C started: A4 flips VISION_EMBEDS_TESSERACT_FALLBACK to false and maps `ocr_preparing`/`ocr_busy`/
  `engine_unavailable` to hold (not breaker faults) using visionStatus().
- Not ours: clients/universal/test/privacy.test.ts fails on main since 9b0a16c (owner commit added
  /registrations/…/complete to the endpoint list).

## Stage B — engine selection (lead, 2026-12-02 16:05)

Evidence: tools/ocr-bench/RESULTS.md (121 synthetic documents, 2,039 amounts; busy machine, so latency is an upper bound),
docs/research/ocr/LICENSING_MATRIX.md, Agent 1's root cause.

| Measure (clean / multilingual / degraded / complex) | Apple Vision | Tesseract.js | PP-OCRv6 small (ONNX, no Python) |
| --- | --- | --- | --- |
| amounts exact % | 93.9 / 95.9 / 93.0 / 92.3 | 98.8 / 89.3 / 77.9 / 94.7 | 100 / 99.8 / 99.0 / 100 |
| statement rows (clean) % | 81.2 | 93.8 | 100 |
| warm receipt median | 0.34 s | 1.06 s (P95 2.8 s; CJK 13–89 s) | 1.25 s native-node; 2.3 s WASM 4 threads; 4.9 s WASM 1 thread |
| added size | 0 | 18.1 MB (shipped) | 31.8 MB models + 14.9 MB ORT WASM (or 45 MB native lib) |
| licence | OS | Apache-2.0 | Apache-2.0 code and weights, MIT runtime |

Findings that decide it: Vision replaces the last digits of right-aligned amounts with accented letters
(`36,237.9łł`) at confidence 1.0 (20 of 21 clean misses), reads multi-column pages column-first (reading order
71.5 %), stalls 1–3 min whenever macOS compiles its models, and breaks Chinese when given all 8 languages.
Tesseract loses decimal points (`442.55` → `44255`), the most dangerous error class, and cannot read ja/ko.

Selected:
1. **PP-OCRv6 small (det + rec + 0/180 cls) on onnxruntime-web, in a dedicated Web Worker, is the qualified
   accuracy engine for every WebView platform and the WebApp** (family `onnx`, id `ppocr-v6-small`). One
   TypeScript pipeline, ported from tools/ocr-bench/runners/onnx.ts with bicubic crops, bundled and
   hash-verified assets, single-threaded (no COOP/COEP), no Python, and no network. The native Rust `ort` route
   (≈2–4× faster) is deferred: it needs cargo packaging of a 45 MB library and a macOS ≥ 13.4 floor, and speed
   is secondary to correctness.
2. **Selection by document type** (orchestrator): statements and scanned PDFs, ONNX first, then Vision, then
   Tesseract. Receipts and account screenshots, Vision first for speed, then ONNX, then Tesseract. A Vision page
   with a garbled numeric token (digits mixed with letters) or with an amount that fails numeric validation
   is re-read by ONNX. Vision gets only the document's or user's languages, never the full list.
3. **Tesseract.js stays as the last-resort fallback only**, and is not offered for ja/ko.
4. **Korean is not qualified** (PP-OCRv6 has no Hangul and drops it silently at confidence 1.0; the Korean
   recogniser needs a language hint and adds 13.5 MB). Korean documents: Vision with ko-KR only, then manual
   review. ₩ is never inferred from a symbol.
5. Sideways photos are a known gap (no page-orientation model): rot90 pages fall back to Vision or Tesseract,
   whose quarter-turn probes exist.
6. Rejected: Surya, EasyOCR, docTR, OCRmyPDF, VLM OCR (A2), PP-OCRv5 mobile (no advantage), v6 tiny as primary
   (no kana, weaker on degraded input).

## Benchmarks, defects, blockers, commits, release readiness

Filled in as agents report. Sources of truth: `tools/ocr-bench/RESULTS.md`, `docs/qa/ocr/DEFECTS.md`,
`docs/qa/ocr/ACCEPTANCE_MATRIX.md`.

### 2026-12-03 00:51 — peer request received during the owner's pause (handle at the 05:51 restart)

From session `tmp-d3`, which has since exited, so no reply could be delivered:
1. The `ws` audit (GHSA-37g9-w4hg-h9qr) is blocked by `ws <= 8.22.2` in clients/universal/package-lock.json. The lead released its lockfile claim; the file was clean and its change is committed in f6980712. At restart, update only `ws` with npm if no one else has, and run `npm audit`.
2. Two test failures to fix and commit independently of the unfinished OCR changes:
   - Rust `tests/vision_worker.rs::a_worker_whose_app_is_gone_stops_itself` fails on hosted macOS.
   - Rails LocalOcr on Linux passes a single argument over 128 KiB and raises E2BIG; send the payload over stdin or a temp file instead.
3. Accounts:
   - A5 adds the optional `origins?: Record<string,string>` to `NewAccount` in src/accounts/backend.ts.
   - Forwarding origins in AccountAssistant.tsx and localBackend.ts is for claude-e7c99098, who owns those files.
   - A5 handles currency and exact integer conversion for foreign accounts in the base-ledger integration.
- 01:0x update (from tmp-85):
  - `ws` is 8.23.1 in d327183c and `npm audit` reports 0, so item 1 is done.
  - Correction: A5 holds AccountAssistant.tsx, localBackend.ts and backend.ts, so A5 forwards the origins: NewAccount.origins, fromCaptureRow `origins: row.origins`, and the localBackend batch context. Commit it on its own.
  - A5 also checks the account capture regression at 10077120.
  - A4 is to implement exact native account batches through a new adapter.
- e7c99098 confirmed the handover: A5 owns forwarding the account origins, including the two reviewed field-provenance mappings. A5 must keep two existing paths in AccountAssistant.tsx working: the Billie Command review from 9a89aab2, and the local follow-ups via followUp() from c9b1b84e.

### 2026-12-03 01:4x — restart after the owner's pause
- The lead committed 36dfeb4e: tauri.mjs runs fetch-models and fails the build when the models don't verify. It applies only when OCR is on and the engines list names onnx.
- A5 is done.
  - 61c4b4e0: account origins forwarded (NewAccount.origins, fromCaptureRow, localBackend batchOrigins).
  - 4c625cdf: on-device account-screenshot OCR (src/accounts/screenshotOcr.ts). It is inert unless the account_screenshot workflow is enabled.
  - The 10077120 regression is fixed in source. **Open:** public/accounts-table.js still has to be rebuilt from committed source by its claim holder, `codex-release-artifacts`, and then test/system/finance_assistant_test.rb run.
- A3, A4 and A6 hit the Fable 5.2 usage limit, which resets at 14:00. Opus replacements are running under the same claim labels.

### 2026-12-03 — Stage C2, D and E
- **Agent 4 (replacement):**
  - 391f5cb0: vision_worker CI test. The background job's input was /dev/null, so the worker exited at once.
  - f0ffe1f9: LocalOcr E2BIG, test only.
  - b6716686: Stage C2 routing and garbled-token re-read.
  - c010ff90: ONNX registered through `virtual:billie-ocr-onnx`.
  - 25561b38: D-22 cancellation race.
- **Agent 3 (replacement):** f50d1207 (PP-OCRv6 small engine), 38f9ac90 (ONNX build gate). Benchmark of the product engine pending.
- **Agent 6 (replacement):**
  - 0f05c76d: Stage D, plus TESSERACT_ADVISORY_REVIEW.md. Residual risk Medium; 5 advisories open and reachable via crafted images.
  - Verdict: ready for Development only, with conditions; never Production.
- **Lead:**
  - 36dfeb4e: fetch-models gate.
  - ee8a17d3: Stage E.
    - ops/dev-ocr.env enables OCR for Dev.app only, with workflows receipt, account_screenshot and scanned_pdf.
    - Engines are apple-vision and onnx. Tesseract is excluded because of the open advisories.
    - A Stable build with OCR on is refused unless BILLIE_OCR_STABLE_AUTHORIZED=1.
    - The browser.real skipped placeholder is fixed (it made the doctor gate always fail).
    - Doctor real-engine gate: 44/44 passed, 0 skipped.
- **Open for the owner:** check in the installed Dev app (no GUI automation allowed) that:
  - assets load and there are no CSP errors;
  - a receipt and a statement read correctly;
  - cancel leaves no worker;
  - nothing is written before Confirm.
- **Dev deploy verified** (ops/dev-update.sh status): ee8a17d3 is deployed, Dev.app build 911, and the app embeds that commit.
  - Build log: `Dev OCR settings: BILLIE_OCR_ENABLED=1 … ENGINES=apple-vision,onnx`, followed by "PP-OCR models verified".
  - The binary embeds `ocr/onnx/*`, `ort-wasm-simd-threaded.wasm`, `ocr/manifest.json` and `ocr-sw.js`.
- **Follow-up:** Tesseract assets (`ocr/core`, `ocr/lang`) still ship when the engine list excludes tesseract. They are dormant: initOcrEngine registers only families allowed by ocrEngineFamilyEnabled. Their asset gating should also follow the engine list.
- **A3 benchmark** (b6877961, RESULTS.md §11): shipped engine, amounts exact clean/multi/degraded/complex = 100 / 99.8 / 99.2 / 100 %.
  - Latency on a loaded machine: 12.0 s per receipt and 20.7 s per statement page. On a quiet machine, about 4.9 s and 10.7 s.
  - Asset size: about 46.7 MB.
