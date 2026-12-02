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

## Benchmarks, defects, blockers, commits, release readiness

Filled in as agents report. Sources of truth: `tools/ocr-bench/RESULTS.md`, `docs/qa/ocr/DEFECTS.md`,
`docs/qa/ocr/ACCEPTANCE_MATRIX.md`.
