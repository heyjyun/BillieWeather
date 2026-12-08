# Native ONNX Runtime for desktop OCR: investigation and decision memo

Status: proposal for owner decision D-8. Date: 2026-12-08. Author: claude-852f5f73-onnx (campaign task H-memo).
Nothing here is implemented. No app code, dependency or build was changed, and no benchmark was run for this memo.

Evidence labels: **[H9]** = measured by the H9 benchmark (`docs/progress/OCR_STAGE_H9_REPORT_zh.md`, raw JSON in
`tools/ocr-bench/results/h9/`): synthetic fixtures, one machine (Apple M6, 16 GB, macOS 27.2.1), onnxruntime-node
1.31.1, macOS only, loaded machine (1 minute load 1-15). **[code]** = read in this checkout today. **[unverified]** =
from general knowledge of the `ort` crate or Apple tooling, not checked here.

## 1. Decision

**Keep onnxruntime-web (WASM) plus Apple Vision as the production OCR runtime. Confirm the earlier recommendation.**
Do not add a native ONNX dependency to the desktop app now. Run a gated, isolated prototype (section 10, phases 1-2)
that decides with end-to-end numbers whether the one real gain, speed on non-Vision paths, is worth about 45 MB of
signed native code per architecture and +50 % peak memory. The prototype shape if it goes ahead: a **supervised worker
process (the same pattern Apple Vision already uses), with `ort` loaded dynamically**, not in-process and not a Tauri sidecar.

Why the previous recommendation holds, and what changes in it:

1. The H9 speed gain is real: native CPU is 0.51x (1 thread) and 0.24x (3 threads) of WASM time on the product
   pipeline, text identical on 30/30 documents [H9]. But on macOS, which is the only platform measured, **Apple Vision
   already reads a document in about 255 ms** versus about 700 ms for PP-OCRv6 small on a native 4-thread runtime and
   about 2.4 s on WASM (final report section on engines; Vision also wins for receipts and screenshots by
   `ENGINE_PRIORITY`, [code] `platformEngines.ts`). ONNX is the engine for statements and scanned PDFs, and for
   languages Vision handles worse; native ONNX would speed up only that slice, and only on macOS.
2. The two concerns the owner brief names are not resolved by H9: **cancellation** (the node binding cannot cancel a
   running session; `Worker.terminate()` crashed the host 4 of 6 times [H9]) and **memory** (+45 % to +51 % peak RSS:
   937 MB to 1359-1413 MB [H9]; Stage F's "about 25 %" was not reproduced).
3. Everything the native path needs from the Rust side (process supervision, deadlines, kill, orphan protection)
   already exists for Vision, so the prototype is cheaper than it looks. That is the revision: the earlier memo
   treated this as a green-field subsystem; it is an extension of `vision_process.rs`. It does not change the verdict.

## 2. What exists today [code]

| Piece | Where | Relevant facts |
|---|---|---|
| ONNX engine (web) | `clients/universal/src/services/ocr/onnx/` | PP-OCRv6 small det + 0/180 cls + rec in a Web Worker; `ortRuntime.ts`: onnxruntime-web extern-wasm build, **1 thread** (no COOP/COEP), no proxy, FP32, `graphOptimizationLevel: "all"`. Cancellation = terminate the Worker. Deadlines `onnx: init 60 s, 30 s + 60 s/page` (`platformEngines.ts`). |
| Models | `onnx/models/models.lock.json`, `fetch-models.mjs`, `ocrAssets.ts` | Three models plus dictionary, about 32 MB, sha256 and byte size pinned; verified when fetched and again at build time; published with SRI hashes and a content version. Model files are not in git; the manifest gates the engine (`ppocrAssetsInManifest`). |
| WASM binary | `ort-wasm-simd-threaded.wasm` 14.8 MB (also 28.7, 29.5, 17.9 MB variants not used) | Shipped only in builds that turn the onnx engine on (`ocrAssets.ts`). |
| Apple Vision | `src-tauri/ocr-apple/BillieVisionOCR.swift`, `build.rs` (swiftc static lib), `src/ocr.rs`, `src/ocr/vision_process.rs` | **Already a supervised child process**: the app re-executes itself with `--billie-vision-worker`, one process per page, own process group. Constants: `DEADLINE` 18 s, `WORKER_LIMIT` 20 s self-stop, SIGTERM then SIGKILL after `TERM_GRACE` 250 ms, `REAP_LIMIT` 2 s, `MAX_WORKERS` 2, `MAX_PENDING` 8 (then `ocr_busy`), `MAX_RESULT_BYTES` 16 MB, `MAX_IMAGE_BYTES` 40 MB. Typed errors (`ocr_timeout`, `ocr_preparing`, `ocr_crashed`, `cancelled`, ...) feed the orchestrator's fallback. Tests simulate hangs and crashes with a shell-script launcher. |
| Orchestrator | `src/services/ocr/orchestrator/` | Engine registry per platform, priority, per-engine deadlines, circuit breaker, health, fallback order. |
| Cargo | `src-tauri/Cargo.toml` | No `ort` and no ONNX crate. No `externalBin`, no `resources`, no entitlements file in `tauri.conf.json`. |
| Signing | `scripts/package.mjs` | Developer ID, `--options runtime` (hardened runtime), `notarytool`, `stapler`, Gatekeeper checks, and a manifest `blockers` list: an ad hoc signature never counts as a release. The Stable app is installed by the owner. |

## 3. Architecture options

| | A. In-process `ort` | B. Supervised worker process (recommended shape) | C. Tauri sidecar (`externalBin`) |
|---|---|---|---|
| What | `ort` linked into the Tauri binary; inference on a Rust thread | App re-executes itself (`--billie-onnx-worker`), as Vision does; worker loads the ORT dylib and models, reads pixels from stdin, writes JSON | A separate binary bundled and signed as a sidecar |
| Cancellation mid-run | Only if `ort` exposes the C API terminate flag on `RunOptions` [unverified; H9 showed the C library supports it: 1.4-10.8 ms via Python, but onnxruntime-node ignores it]. Otherwise cooperative between stages only (median about 60 ms, max 265 ms [H9]) | SIGKILL of the process group: about 5 ms [H9]. Independent of any binding behaviour | Same as B |
| Crash isolation | A native crash or abort takes down the app and the user's open ledger session. H9 saw an uncaught `Napi::Error` abort the process after a mid-run `Worker.terminate()` | A crash is `ocr_crashed` and the orchestrator falls back to WASM/Vision | Same as B |
| Memory release | `session.release()` did not lower RSS in either runtime [H9, Node; Rust untested]. In-process, the app carries 1.4 GB until exit | Process exit returns everything. A per-batch or idle-timeout worker bounds the footprint | Same as B |
| Memory limit enforcement | Impossible without killing the app | Parent can poll RSS (`proc_pidinfo`) and kill above a budget; macOS has no reliable `RLIMIT_AS`, so this is a watchdog, not a hard limit [unverified for exact behaviour] | Same as B |
| Startup | Sessions created once at first use (about 40-60 ms warm, 80-110 ms cold [H9]) | Adds process spawn plus session creation per worker; **amortised only if one worker serves several pages** | Same as B |
| Dev cost | Lowest | Moderate, mostly reuse of `vision_process.rs` | Highest: separate build target, extra signing identity entry, `externalBin` triple naming |
| Fit with existing code | New failure domain inside the app | Same supervision model, same error vocabulary, same tests pattern | Different packaging path than Vision |

Reasons to reject A: it removes the only reliable cancellation and crash-containment lever, and the project already
chose process isolation for the engine that could hang (Vision). Reasons to reject C over B: a sidecar buys nothing
the self re-exec does not, and adds a second binary to sign and notarize; Vision's worker is already the same
signed executable, which also avoids a second code-signing identity and `com.apple.quarantine` surprises.

Worker protocol for B (extends the Vision contract): stdin carries a length-prefixed batch of decoded pages (the
image decode stays in the WebView or Rust; today the WASM worker also receives pixels), stdout carries JSON lines per
page with the existing `UnifiedOcrResult` shape. A worker serves pages until idle for N seconds or a request count
is reached, then exits. Errors reuse the Vision strings so `VISION_NOT_ANSWERING`-style fallback logic generalises
(`ocr_timeout`, `ocr_crashed`, `ocr_busy`, `cancelled`, `engine_unavailable`).

## 4. Cancellation and timeouts

- WASM today: terminate the Worker (works, discards the session).
- node binding [H9]: `RunOptions.terminate` ignored; cooperative cancellation between stages and recognition
  batches only; worst-case latency is one `session.run` plus synchronous pre/post-processing (native 4 threads:
  detection up to about 450 ms, recognition about 176 ms; WASM detection up to 1809 ms).
- Worker process (B): SIGKILL, about 5 ms [H9], plus the existing orphan protection (`WORKER_LIMIT` self-stop,
  watching stdin). Deadlines per page follow the Vision model: a per-request deadline owned by the parent, killed on
  expiry, with a separate init deadline. Because native is faster than WASM, `onnx` deadlines need not grow.
- Open item: whether `ort` exposes `RunOptions` terminate. Under B it is a refinement (a faster, cleaner stop that
  keeps a warm session) rather than a requirement. Verify in phase 1; do not rely on it.

## 5. Memory limits

[H9] peak RSS, product pipeline, small model: WASM 937 MB (760-1049), native 1 thread 1359 MB, native 3 threads
1413 MB. Lab pipeline (not the product) reads higher: native 2.1-2.4 GB. No unbounded growth over 200 documents
(plateau with large swings); `session.release()` frees nothing; disabling the memory arena saves about 10-20 % RSS for
5-8 % more latency. Native CPU per document: 1.3 CPU s (1 thread), 2.6 (4 threads), 4.1 (8 threads); WASM 2.8.

Policy for a prototype under B:

- Budget the worker at 1.6 GB RSS (1413 MB measured peak plus margin); the parent kills and reports `ocr_busy`/
  fallback above it. Never run more than **one** native worker concurrently (Vision allows 2; two native workers
  would be about 2.8 GB plus the app and WebView). Concurrency comes from queueing, not from parallel workers.
- Do not start a native worker when the machine is memory constrained (free plus inactive pages below a threshold);
  fall back to WASM, which has the lower footprint. Threshold to be measured in phase 2, not guessed here.
- Use 2 intra-op threads in the background and 3-4 in the foreground; 8 threads costs 1.6x the CPU for 15 % more speed.
- Arena off is a reasonable default for a short-lived worker [H9: about -10-20 % RSS]; decide on end-to-end data.

## 6. Model integrity

Existing chain [code]: `models.lock.json` pins URL, sha256 and byte size per file; `fetch-models.mjs` verifies on fetch
and with `--check`; `ocrAssets.ts` re-verifies at build time and refuses the engine if a hash differs; the web path
publishes SRI hashes and a content version. For native:

1. Reuse the same lock file as the single source of truth. No second model set.
2. If models are bundled in the app (Resources/ocr), the code signature already seals them; the worker still
   re-hashes at first start (the models are 32 MB; hashing costs on the order of 100 ms, measure it) and refuses to
   load on mismatch.
3. If models are downloaded at run time (not today), hash to a temp file, verify, `rename` atomically, then load by
   path with no TOCTOU window (open once, verify the open descriptor's content).
4. **The ORT dylib is a second integrity surface.** Pin its sha256 in the lock file (45,331,560 bytes for
   `libonnxruntime.1.31.1.dylib` darwin-arm64 [`tools/ocr-bench/results/ort-binary-sizes.txt`]), load it only by
   absolute path from inside the signed bundle (`ORT_DYLIB_PATH` style), never via `DYLD_*` or the working
   directory. Library validation of the hardened runtime then rejects a swapped or unsigned library.

## 7. Startup overhead and multi-document workloads

[H9] cold (process start to first document): WASM 1916 ms, native 1 thread 1024 ms, native 3 threads 546 ms;
session load 195 ms (WASM) versus 81-110 ms (native). Three sessions create in 37-60 ms warm. Rebuilding sessions
per document cost about +8 % on receipts and was noise on statements; no first-run warm-up penalty. Core ML adds
0.2-2.6 s per new input shape and is excluded.

Implications for B: a spawn adds tens of milliseconds; dyld loading a 45 MB dylib adds an unmeasured amount
[unverified, measure in phase 2]. Because a typical import is many pages (statements: about 1.2 s per page native at
3 threads versus 4.6 s WASM [H9]), the break-even is clearly in favour of **one worker per document or per batch,
not per page**. That differs from Vision (one process per page, because Vision calls cannot be interrupted and
pages are quick). Stage F-style findings on recognition batch size apply: keep batch 6; batch 1 is 31 % faster but
changed the text of 5 of 30 documents and needs an accuracy evaluation first [H9].

## 8. Apple Vision interop and engine selection

- Both engines stay behind the existing `OcrEngineV2` contract and registry (`platformEngines.ts`). A native ONNX
  engine would be a third registration (id distinct from `ppocr-v6-small`, e.g. `ppocr-v6-small-native`) sharing
  the model identity, so results and statistics stay attributable.
- Selection stays order-based: receipts and screenshots Vision first (255 ms), statements and scans ONNX first. The
  native engine replaces WASM *inside* the ONNX slot; on failure the orchestrator already falls through, so the order
  becomes `native-onnx -> wasm-onnx -> vision/tesseract` for statements. This needs no change to consumers.
- Two engines on one document is already supported (selective second engine: Vision primary runs the second engine
  40 of 159 times). A fast native second engine would make that selective re-recognition cheaper; this is the
  place where the speed matters most and should be a measured part of the end-to-end plan.
- Resource coordination: Vision workers (2) and a native worker (1, up to 1.6 GB) can overlap. Add a shared admission
  rule in the Rust layer (total OCR worker budget) before enabling both.
- Neural Engine: Vision's one-time compilation and the `compilerBusy` signal (`ane.rs`) are independent of ONNX CPU
  inference. ORT's Core ML provider is **not recommended**: the default `'coreml'` string silently produced wrong
  detection output (max probability-map error 0.90-0.98), and MLProgram was 1.9x slower overall [H9].

## 9. WASM fallback, Web and mobile

- WASM stays the Web and mobile engine and the automatic fallback on desktop. The prototype must be removable by
  one flag with no change to WASM behaviour; the WASM Worker path stays tested in CI.
- Fallback triggers: engine missing or dylib failed verification, spawn failure, `ocr_timeout`, `ocr_crashed`,
  worker over memory budget, circuit breaker open, low-memory admission refusal.
- Text equivalence: native equals WASM on 30/30 documents for small (tiny: 29/30; Stage F: 120/121) [H9]. Results are
  therefore not byte-identical in general: a native result must record its engine id and a pipeline version so
  stored shadow reviews and learning keys never mix engines silently.
- Not measured, no conclusion: Windows, Linux, iOS, Android, Intel Mac [H9]. Mobile keeps ML Kit/Vision plugins. If
  Windows or Linux desktop ever ships, the same B design needs per-platform dylibs and signing (the npm package
  carries Windows DirectML and dxcompiler at 17-22 MB extra each; those must not be taken for a macOS build).

## 10. macOS packaging, signing and notarization

Facts [`ort-binary-sizes.txt`, H9 section 11]: `libonnxruntime.1.31.1.dylib` darwin-arm64 = 45.3 MB (the npm package
ships two identical copies, a pruning detail); the node binding is 0.3 MB. Linux x64 is 47.6 MB. A Rust build via
`ort` would download or link its own ORT build; size and exact contents [unverified until phase 1], expect the same
order of magnitude (about 25-50 MB).

Implications:

1. **Size.** About +45 MB per architecture in the app bundle and DMG (the DMG compresses dylibs modestly). If the
   Stable app is universal (arm64 + x86_64; whether it is was not determined here, `package.mjs` records `lipo -archs`),
   the cost is about +90 MB, or the native engine ships arm64-only and Intel Macs stay on WASM, which is acceptable
   because WASM is the fallback anyway. Compare: the WASM binary is 14.8 MB and the models 32 MB.
2. **Code signing.** Every Mach-O in the bundle must be signed with the Developer ID and `--options runtime`
   (`package.mjs` signs the app with `--deep`-style verification; nested dylibs should be signed individually
   inside-out, an explicit step to add rather than relying on `--deep`). The dylib must be signed with the *same Team ID*
   as the app, because hardened-runtime library validation rejects libraries from another team unless the
   `com.apple.security.cs.disable-library-validation` entitlement is granted. **Do not grant that entitlement**;
   re-sign the upstream dylib with the project identity at packaging time. This is the main packaging risk: it must
   be proven with a real signed and notarized build, which is a Stable build task under D-8 and outside this memo.
3. **Notarization.** `notarytool` scans nested binaries; an upstream-signed or unsigned dylib is the usual rejection
   cause. Expect to re-sign, then submit. Stapling applies to the DMG as today. No extra network or entitlements
   needed for CPU inference; JIT entitlements are not required by ORT CPU [unverified; confirm in phase 1].
4. **Gatekeeper/quarantine.** A dylib inside the signed bundle inherits the bundle's assessment; one downloaded
   separately at run time would be quarantined or unsigned. Therefore: bundle it, never download it.
5. **Dev vs Stable.** The Dev app (`com.billieweather.client.dev`) is built by `ops/dev-update.sh` from a `git archive`
   snapshot and signed ad hoc locally; it can carry the prototype without any of the Stable obligations above. That
   is the correct place for phase 2. The build must make the dylib opt-in (Cargo feature plus `load-dynamic`
   style loading) so a default Stable build contains no ORT code or file.
6. **Supply chain.** New native crate and a prebuilt binary download (the `ort` crate fetches ONNX Runtime binaries
   at build time by default [unverified]). Prefer vendoring or hash-pinning the artifact, record it in `cargo audit`
   and the third-party notices (`public/ocr/THIRD_PARTY_NOTICES.txt`), and note the project already carries 7
   unpatched `cargo audit` warnings.

## 11. Stable/Production impact

Zero if the work stays behind a Cargo feature that default builds do not enable, with the Stable build recipe
unchanged. Adding the dependency to a Stable build is a **release decision** (owner brief section 12): size,
signing path, notarization, rollback (the prior Stable remains installable; a native engine failure falls back to
WASM at run time, so rollback of behaviour needs no reinstall if a remote or local flag exists). Nothing in this memo
authorizes a Stable build, Production deploy or push.

## 12. Phased path and end-to-end measurement plan

Phases, each independently stoppable; the exit of each phase is a written go/no-go, and owner decision D-8 gates phase 2:

| Phase | Work | Output | Gate |
|---|---|---|---|
| 0 (now) | This memo; keep WASM + Vision | Decision record | none |
| 1 | Scratch spike outside the repo: Rust binary with `ort` (dynamic load) on the three models: does `RunOptions` terminate exist and work, dylib size/contents, RSS, session creation, thread control, text equality on the 30-document H9 sample | Spike report | Rust cancellation and size acceptable; no app change |
| 2 | Dev-app prototype behind a Cargo feature and a Dev flag: `--billie-onnx-worker`, supervision reusing `vision_process.rs` limits, orchestrator registration, automatic WASM fallback, fault-injection tests (hang, crash, OOM kill, corrupt model, missing dylib) in the same style as the Vision shell-script launcher tests | Dev build, tests | D-8 approved; no Stable |
| 3 | End-to-end comparison on the full 121-document bench plus stress set, accuracy scored by the bench (not text equality alone) | Comparison report | Accuracy not worse; latency and memory win on the target slice |
| 4 | Release decision: signed and notarized Stable candidate with the re-signed dylib; arm64-only versus universal | Owner decision | Owner |

End-to-end measurement plan (replaces standalone inference timings, which H9 already provides). Measure the **user-visible
path** in the Dev app and the Vite client: file selection to results on screen, through decode (WebView or PDF
rasterisation, `pdfRaster.ts`), IPC pixel transfer (the cost of moving a large bitmap to a worker, not measured by H9),
engine selection and orchestrator overhead, worker spawn, session creation, detection, recognition, result
marshalling, post-processing (finance-core document intelligence, receipt reconcile) and UI update. For each arm
(WASM, Vision, native ONNX, and the selective Vision plus second engine) record: p50/p90/max wall time per document
type (receipt, screenshot, statement, multi-page PDF), cold first document and warm, CPU seconds, peak RSS of every
process in the tree (sum, not just the worker), OCR accuracy by the bench scoring on the 121 documents, and fallback
rates. Workloads: single document; 10 and 50 documents queued back to back; mixed types; two concurrent imports;
cancel at random points (latency from user action to freed resources and a clean orchestrator state); a worker
killed externally; a corrupted model; 200+ documents for RSS plateau; low-memory conditions. Run 5 rounds, fresh
process each, arm order rotated, record 1 minute load, and report only same-table ratios as H9 did. Fixtures stay
synthetic or public; no private records, no real financial data.

Decision rule suggested for the owner: proceed past phase 3 only if the native arm cuts statement-import wall time
(end to end, not inference alone) by at least 40 % at an accuracy no worse than WASM, with peak combined RSS under
1.6 GB for the worker and no unresolved signing blocker. Otherwise remain on WASM plus Vision and close D-8.

## 13. Open items and limits

- Optional ort startup/RSS spike was **not run**: it needs the `ort` crate and an ORT binary downloaded from the
  network, which falls outside the offline, no-new-dependency scope given for this memo. It is phase 1.
- H9 used onnxruntime-node, not the Rust binding; cancellation, memory release and thread behaviour may differ.
- Single machine, macOS only, loaded host, synthetic images, 30-document sample; ratios are more reliable than absolutes.
- The Mac mini has no Dev runtime (Dev.app not running services here), so GUI or app-level timing cannot be taken
  from this checkout today.
