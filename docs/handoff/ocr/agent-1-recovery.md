# Agent 1: OCR failure recovery (macOS Vision worker, Tesseract fallback)

Label `claude-fc3986bc-a1`. Status: **Stage A done**, plus the lead's defects D-01, D-08, D-15, D-16, D-17, D-18 (section 7). Commits in "Commits".
OCR stays off by default (`VITE_BILLIE_OCR_ENABLED`); nothing here changes behaviour with OCR off.

Claimed: `clients/universal/src-tauri/src/ocr.rs`, `src-tauri/src/ocr/`, `src-tauri/ocr-apple/`,
`src-tauri/tests/vision_worker.rs`, `src-tauri/src/lib.rs` (not edited), `src/services/ocr/{nativeEngines,tesseractEngine,pdfRaster}.ts`,
`test/ocr/`, `test/desktopOcr.test.ts`, `test/tesseractLimits.test.ts`, this file.

## 1. Root cause: what is the OS, what was ours

**Operating system (not fixable by us, only contained):**

- The first recognition under a new executable or bundle identity makes macOS compile Vision's text
  models for the Neural Engine in `ANECompilerService` (XPC), then caches them in
  `~/Library/Caches/<name>/com.apple.e5rt.e5bundlecache/<OS build>`. Measured today: **106.6 s, 146.2 s,
  118.7 s** cold (fresh names, with load averages of 17-25 from other agents). Earlier sources say
  34-54 s on an idle Mac (Phase 5.2) and 62-93 s, once 226 s, in test runs (3aa99d4). While it runs, the
  client process simply waits in Vision. This is the "hang in model initialisation" and "ANE
  compilation exceeds deadlines" of the historical reports, and it is real.
- **System-wide stall (new finding, 2026-12-02).** Even with a warm cache, each recognition calls
  `e5rt_e5_compiler_compile` (Espresso), which makes a *synchronous XPC call* to the one system
  `ANECompilerService`. `sample` of a worker that was stuck 7 s
  (`$S/sample-24652.txt`): main thread `run_worker → recognize → e5rt_e5_compiler_compile →
  AppleNeuralEngine → xpc_connection_send_message_with_reply_sync → mach_msg2_trap`. The Vision queue
  waits on a semaphore. During this, `ANECompilerService` (pid 98358) had run at ~99% CPU for 21+ minutes
  compiling for some other client: another agent's cold CLI, or another app on this Mac (the e5rt
  caches show Notta and XProtect also use the Neural Engine). Every Vision client on the Mac, warm or
  not, waited behind it. This is the "intermittent hang in model initialisation" outside first use.
  It is OS behaviour, outside our control, and can last minutes. The stuck call is an interruptible
  `mach_msg`, so SIGTERM ends the worker in milliseconds.
- Warm Vision never hung when the compiler service was idle: 24 sequential and 42 concurrent CLI
  runs all exited 0 with text.
- Earlier sources (not re-measured here, to save two more cold compiles): a client killed mid-compile throws the
  work away (Phase 5.2: a 5 s kill, then two 18 s timeouts, then an uninterrupted 33.9 s preparation;
  3aa99d4: leftover `*.tmp.*` bundles), and cold clients that start together queue behind each other
  (49/60/72 s).

**Our defects, found in the code and fixed (section 3):**

1. *Unbounded reap after a kill.* `supervise` and the preparation called `child.kill().await`, which
   waits for the process to exit with no bound. A worker inside an uninterruptible kernel call (a
   Neural Engine driver request is the likely case) does not die on SIGKILL until that call returns. The
   request then never returned, its slot was never released, and every later request was refused for
   the rest of the run. The preparation stayed `Running` forever, so every request waited the full
   18 s. Now: TERM → 250 ms → KILL → reap within 2 s, then the `Child` goes to tokio's orphan reaper
   and the request returns anyway.
2. *A second request failed spuriously.* While one page ran, any other request (another screen, a
   receipt during an import) got `recognition_failed`, indistinguishable from a real failure. Now
   two workers run at once and up to 8 requests are accepted, the rest queued within their own
   deadline. A full queue answers `ocr_busy`, and a queued request can be cancelled without starting a
   worker.
3. *Orphan race.* A worker records its parent at startup and exits when the parent changes. If the
   app died before that (parent already launchd), the change was never seen and the worker ran to its
   20 s limit. Reproduced by hand: the orphan kept running with ppid 1. Now a parent of 1 counts as
   "app gone".
4. *Self-stop via `exit()`.* The worker's watchdog used `std::process::exit`, which runs atexit
   handlers and C++ destructors that can block on locks held by the stuck Vision thread. Now `_exit`.
5. *Only the worker pid was killed.* Anything a worker started survived it. Workers now run in their
   own process group, and stopping signals the group.
6. *No structured errors.* A crash, a worker that stopped itself, a failed preparation and a busy
   engine all came back as `recognition_failed`. Now each has its own code (section 4), and the
   adapter sends the whole document to Tesseract for every code that means "Vision is not answering".

**Claims that are out of date:** "blocking FFI workers outlive frontend timeouts" and "JS cancellation
does not stop native execution". Since 8ea4c3d Vision runs in a child process. JS cancel and the JS
20 s timeout both call `ocr_cancel_image`, and the worker is stopped; measured below. "The Tesseract
fallback is not validated in final packages" is partly addressed: the Dev.app binary embeds all
seven `/ocr/` assets, and the packaged CSP lets real Tesseract run in WebKit 27.2 (section 5). The
fallback was not run inside the installed app (launching it is forbidden).

## 2. Reproduction and measurements (Darwin 27.2.1 / 26B131, Apple M4)

Scratch: `S=$TMPDIR/…/a1`. The CLI is the exact Swift the app links:
`xcrun swiftc -O ocr-apple/BillieVisionOCR.swift ocr-apple/cli/main.swift -o $S/billie-vision-cli`.
Driver `bench.py <exe> <n> <concurrency> <timeout> <images…>` runs one process per image with a hard
timeout, runs `sample <pid>` on anything that exceeds it (never triggered), and records exit code,
line count and errors. Cold = copy the CLI to a new name (`bw-a1-cold-N`), so its e5rt cache is empty.
The caches were deleted afterwards.

| Run | n | Result |
| --- | --- | --- |
| CLI warm, sequential, 4 fixtures, load avg ~25 | 24 | 24/24 ok, 0 hung; min 0.85, p50 2.24, p90 4.24, max 8.04 s |
| CLI warm, 2 concurrent, load avg ~6 | 21 | 21/21 ok; p50 0.89, p90 1.20, max 1.51 s |
| CLI warm, 3 concurrent | 21 | 21/21 ok; p50 1.08, p90 1.59, max 1.98 s |
| CLI cold (fresh executable name) | 3 | 106.6 / 146.2 / 118.7 s, all correct; `ANECompilerService` busy throughout |
| CLI right after cold | 3+3 | 3.0-4.8 s, 1.4-1.8 s |
| App worker binary (`--billie-vision-worker`), seq / 3 concurrent, 2026-12-02 00:34-00:42, while `ANECompilerService` was busy with another client | 21+21 | **42/42 stopped themselves at 20.06-20.26 s** (exit 3, the 20 s self-limit); 0 left running. See the system-wide stall below |
| SIGTERM to a real worker blocked inside Vision (250 ms after its input) | 10 | 10/10 ended by SIGTERM in 4-9 ms; SIGKILL never needed |
| Leftover worker processes after all runs (`pgrep -f billie-vision`) | – | 0 |

Commands for the app-binary rows: `python3 $S/worker_bench.py src-tauri/target/debug/billieweather test/ocr-fixtures`.

## 3. Fixes (`src-tauri/src/ocr/vision_process.rs`, `preparation.rs`, `nativeEngines.ts`)

- One deadline (18 s) covers waiting for the preparation, for a worker slot, and reading.
- Stop = SIGTERM to the worker's process group, SIGKILL after 250 ms, reap within 2 s; the request
  returns after at most deadline + 2.25 s even if the kernel holds the process.
- 2 concurrent workers, 8 accepted requests; `ocr_busy` beyond that; cancel works before dispatch,
  while waiting for the preparation, while queued and while running.
- Preparation (first commit): stopped the same bounded way, limit 180 s → 300 s. **Superseded by
  the D-17 redesign in section 7**: one long-lived preparation per run, stopped only when it shows no
  progress. A failed preparation returns `engine_unavailable` at once instead of `recognition_failed`
  on every page.
- Worker watchdog: `_exit`, and a parent of 1 counts as "app gone".
- Adapter: `VISION_NOT_ANSWERING = ocr_timeout | ocr_preparing | ocr_busy | engine_unavailable`.
  Any of them sends the whole document to the fallback once, and no further page goes to Vision.
  Page errors keep the native code in the message ("Text recognition failed (ocr_crashed).").
- Test-only stand-in worker: `Launcher::Shell` (compiled only under `cfg(test)`) runs a shell script in place of
  the worker, so hangs, TERM-ignoring workers with children, crashes, floods and stuck preparations
  are reproducible without Vision.

## 4. Cancellation and cleanup evidence (`cargo test -j 3`)

| Test | Result |
| --- | --- |
| `a_hung_worker_is_killed_at_the_deadline_and_nothing_is_left_behind`: the worker ignores SIGTERM and has a child; deadline 400 ms | PASS: returned after 654 ms; worker reaped, child gone, slot free. Mutation check: without the group signal the test FAILS ("a process the worker started is still running") |
| `cancelling_a_running_worker_stops_it_at_once` | PASS: 276 ms, nothing left |
| `requests_queue_for_a_worker_instead_of_failing_and_the_queue_is_bounded` | PASS: 3 requests with 2 slots all succeed (queued, ≥ 800 ms); 4th gets `ocr_busy`; a queued request is cancelled |
| `crashes_oversized_and_invalid_output_are_reported_and_reaped` | PASS: SEGV → `ocr_crashed`; exit 3 → `ocr_timeout`; garbage → `recognition_failed`; endless output refused at 16 MB and the writer stopped |
| `a_failed_preparation_reports_vision_unavailable_at_once` | PASS (< 2 s, `engine_unavailable`) |
| `a_preparation_that_never_ends_…`: the preparation ignores TERM | PASS: requests answer `ocr_preparing` at their deadline; the preparation is killed at its limit, nothing left |
| `tests/vision_worker.rs::a_worker_whose_app_is_gone_stops_itself`: the parent shell is killed and the worker's stdin stays open | PASS: stopped 259 ms after its parent died. The first version of this test was a false pass and was rewritten; the race it missed is defect 3 |
| `tests/vision_worker.rs` real Vision: preparation, bad input, synthetic statement | PASS (67 s incl. preparation) |
| Whole crate: 56 lib + 4 integration | PASS |

The case where a process survives SIGKILL (stuck in the kernel) cannot be simulated. The bound is
implemented but NOT TESTED against a real stuck process.

## 5. OCR completes with Vision unavailable

- `test/ocr/visionUnavailable.real.test.ts`: the desktop adapter with Vision failing in each way the
  native side reports, using the **real** Tesseract WASM and the shipped model files, through the real import
  pipeline. Run under `sandbox-exec -p '(version 1)(allow default)(deny network*)'` (a fetch there
  fails with ENOTFOUND):

  | Vision | Result (multipage statement, 2 pages) |
  | --- | --- |
  | `engine_unavailable` | PASS 8/8 rows, 0 wrong-but-ready, 2.1 s |
  | `ocr_timeout` | PASS 8/8, 2.3 s |
  | `ocr_crashed` on every page | PASS 8/8, 1.7 s |
  | IPC never answers (adapter's 20 s deadline) | PASS 8/8, 22.1 s |

- Packaging: `ocrAssets.ts` emits the worker, 3 cores and 3 models for every non-mobile Tauri
  platform; `strings` on `/Applications/BillieWeather Dev.app/Contents/MacOS/billieweather` (read
  only) finds all 7 `/ocr/…` paths embedded and the CSP `script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' …`.
- CSP: `$S/csp/run.mjs` serves exactly those assets with the `tauri.conf.json` CSP header and runs
  real Tesseract (`workerBlobURL:false`, as the app) in headless WebKit 27.2: PASS, the right text in 1.2 s,
  0 CSP violations, 0 requests outside the origin. This is the app's configuration in WebKit, not the
  installed app.

- Receipt, account-screenshot and scanned-PDF flows: the full client suite passed on the working tree
  (150 files, 1747 tests; 1 failure, the privacy rule against print macros, caused by my `eprintln!` in
  unit tests, then fixed: 36/36). `test/ocr/browser.real.test.ts` (real Tesseract in Chromium, pdf.js
  scanned PDF, synthetic receipt, network guarded, offline) **skips itself on this Mac**:
  playwright-core 1.65 wants Chromium revision 1254, and only 1243/1255 are installed. With
  `BILLIE_TEST_CHROMIUM_CHANNEL=chrome` (installed Chrome, headless, throwaway profile): 13/13 PASS,
  including scanned-statement.pdf (3.8 s) and the receipt.

## 7. Lead's defects from Agent 6's baseline (docs/qa/ocr/DEFECTS.md)

**D-17 / D-16, ANE compile stalls and 18-25 s Vision timeouts under load: FIXED (design), PASS (deterministic tests).**
More measurements first:

- A real cold preparation of the app binary (`target/debug/billieweather --billie-vision-prepare`,
  identity `billieweather` with one model missing) took 108 s and compiled all three models
  (`1D23F4B0`, `66F0912A`, `B3F99F6F`), **but exited 1: its read came back with no text**. With a fresh CLI
  name, the cold `prepare.png` read also returned 0 lines (106 s), while the next process read the
  3 lines in 0.42-0.54 s. A second read *inside the same process* also returned nothing (tried, then
  reverted). So after a cold compile the preparation must be retried in a **new process**.
- `prepare.png` alone warms all three models that the statement, receipt, rotated and Chinese fixtures use.
  The models are not the gap; the killing was.
- My cargo-built identity showed the loop in action: 43 abandoned `*.tmp.<pid>_*.bundle` entries for
  one model, each pid one of my benchmark workers that started the compile and died at its 20 s limit.
  The model never finished until an uninterrupted preparation ran (108 s). My benchmark had bypassed the
  app's preparation; the app itself waits for its preparation.

Design now (`src-tauri/src/ocr/preparation.rs`, `ane.rs`, `vision_process.rs`):

- One preparation per app run, never stopped by request deadlines. It is stopped only when it makes
  **no progress for 60 s** (`STALL_LIMIT`), or at a hard **20 min** (`PREPARE_LIMIT`). The worker's
  own self-limit is the same 20 min, and it still stops at once when the app is gone. After a failure
  the second process starts at once (`MAX_ATTEMPTS = 2`); after two failures, `engine_unavailable`
  for this run.
- **How "compiling" is told from "hung"** (`ane.rs`, checked every 2 s): *compiling* = a
  `~/Library/Caches/*/com.apple.e5rt.e5bundlecache/<build>/<model>/<hash>.tmp.<our pid>_*.bundle` exists (the
  e5rt cache names partial compiles after the client pid; verified against live worker pids), *or*
  `ANECompilerService` is above 20% CPU in `ps` (the system compiler is working, and every Vision call
  queues behind it). *Hung* = neither, for 60 s. The 20% threshold, 60 s stall and 2 s period are
  judgement calls, not measurements.
- Requests wait for a running preparation at most **2 s** (`PREPARE_GRACE`; warm takes 0.4-0.6 s), then
  answer `ocr_preparing` and Tesseract reads the document. While the system compiler is busy no worker
  is started at all (`ocr_preparing` in < 0.5 s). A worker that times out while the compiler is
  busy is reported as `ocr_preparing`; one that times out with the compiler idle as `ocr_timeout`
  (Vision itself hung). The orchestrator can count only the latter toward a circuit breaker.
- Tests: `a_hung_preparation_is_stopped_after_the_stall_limit_and_nothing_is_left`,
  `a_preparation_that_makes_progress_is_never_stopped_by_the_stall_limit` (progress for 4x the stall
  limit → Ready; hard limit still applies), `a_failed_attempt_is_retried_at_once_in_a_new_process…`,
  `requests_fall_back_at_once_while_the_system_compiler_is_busy` (no worker started),
  `a_timeout_while_the_compiler_is_busy_is_reported_as_preparing_not_hung`, and the updated stuck-preparation
  test (request answered within the grace, preparation killed at its hard limit, nothing left).
  Whole crate: 61 lib + 4 integration PASS (real Vision included, 104 s, with the compiler busy part of the time).
- NOT TESTED: the full app path with the real compiler (VisionJobs spawns `current_exe`, which in
  `cargo test` is the test harness). The probes were exercised on this Mac (`ane::tests`), and the tmp naming
  was checked against live pids by hand.

**D-01, no pixel limit: FIXED, PASS.** `tesseractEngine.ts` refuses pages whose PNG/JPEG header declares more than
`OCR_MAX_PIXELS = 60_000_000` (Vision's `maxPixels`) with `too_large`, before the engine starts or anything
decodes. Test: a 29-byte PNG declaring 20000x20000 is refused and `createWorker` is never called.
`pdfRaster.ts` passes `maxImageSize: OCR_MAX_PIXELS` to pdf.js, so an oversized image inside a PDF is skipped,
not decoded; the page canvas was already capped at 24 MP. Regression: the scanned PDF still reads 8/8 in
Chromium. An oversized image inside a PDF is NOT TESTED (no fixture). **For Agent 4:** replace the local
constant with the shared policy constant when it exists (TODO in `tesseractEngine.ts`). Other document
paths (`readLocalDocument.ts`, not mine) still need the same header check.

**D-18, missing or corrupt model fails only at the 60 s limit: FIXED, PASS.** Cause: tesseract.js
reports a failed `initialize` only to `errorHandler` and never settles `createWorker` (its init chain ends in
`.catch(() => {})`). `errorHandler` now fails the start at once with `engine_unavailable`, and the asset set is remembered,
so later documents are refused without starting another worker. The stuck worker is unreachable, so at most
one stays per run. Real engine, empty model folder: **60.0 s → 90 ms**; corrupt `eng.traineddata.gz`:
**60.0 s → 89 ms**. Unit test with the tesseract.js behaviour mocked.

**D-08, browser.real silently skipped: FIXED, PASS.** It now tries Playwright's revision, then every installed
Playwright Chromium revision (newest first), then Google Chrome. With none it FAILS with
`BLOCKED: … NOT TESTED` and the reasons. Here it uses `chromium-1255` (Chrome for Testing 159): 13/13 in
three runs. One earlier run right after the edit failed all 13 in under 110 ms each, consistent with the dev server's first
dependency optimisation; it was not reproduced.

**D-15, Tesseract inside tesseract.js-core: NO NEWER RELEASE EXISTS.** The shipped core reports
`TessBaseAPI.Version()` = `5.1.0-288-g2a9c1` (read from the 7.0.0 package itself). npm (read only, 2026-12-02):
tesseract.js-core versions end at **7.0.0** (2025-12-15, the one we ship); `latest` is a 6.1.2 backport
(published 10 minutes after 7.0.0, 30.6 MB unpacked); tesseract.js ends at 7.0.0. No package.json change to
request. Mitigations in place: D-01 pixel limit, load and page time limits, worker isolation.

**BILLIE_QA_APP_BINARY for Agent 6:** `/var/folders/vt/gh45v9hj5gs3zdd_qv1t2nyc0000gn/T/billie-a1-qa/billieweather`
(cargo debug build of the tree of the third commit below, sha256 prefix `1bb5712b622a5395`, executable name
`billieweather`, so it shares the `~/Library/Caches/billieweather` e5rt cache, which is warm). Not deleted.
`src-tauri/target/debug/billieweather` is the same build but is rebuilt by anyone who runs cargo.

## 8. Third batch (2026-12-02, after Agent 4's orchestrator d9007aa)

**Warm baseline with the system compiler idle** (load ~2, app binary, `worker_bench.py`): preparation
exit 0; sequential 21/21, p50 0.72 s, max 1.30 s; three at once 21/21, p50 1.01 s, max 1.94 s; SIGTERM
inside Vision ends the worker in 4-9 ms (10/10); 0 processes left. So the 20 s failures of section 2 were
the compiler stall, not the worker.

**Shared document policy (D-01).** `tesseractEngine.ts` now calls `checkOcrImage` with
`OCR_DOCUMENT_POLICY` (50 MP, 16 384 px a side, 25 MB) in place of my local 60 MP constant; `pdfRaster.ts`
passes `maxImagePixels` to pdf.js. Vision (`BillieVisionOCR.swift`) uses the same 50 MP / 16 384 px and now
reads the size from the image properties **before decoding**, for every format ImageIO reads, HEIC and
TIFF included (before, it decoded first and checked after). Fixtures `test/ocr/oversized-60mp.png`
(7 KB, 10000x6000) and `oversized-side.png` (119 bytes, 20000x16): refused as `too_large` by Tesseract
without decoding and by Vision in under 1 s. PASS. HEIC/TIFF: the code path is the same properties
read, but there is no oversized HEIC or TIFF fixture, so that case is NOT TESTED. Tesseract refuses HEIC outright and
does not decode TIFF.

**Truncated images (found by Agent 6's `visionLimits.accept.ts`, not caused by my changes: the
committed Swift behaved the same).** ImageIO decodes a cut file to a partly blank image and reports it
complete (`CGImageSourceGetStatus*` is `statusComplete` before and after decoding, also for an
incremental source). A PNG cut in half came back as an empty page with no error; a JPEG cut at 70%
returned **22 of its 31 lines** with no error, which on a statement is silently missing rows. Vision now
checks the container first: a PNG must end with IEND, a JPEG must have an end-of-image marker after its
first scan; otherwise `decode_failed`. PASS: PNG and JPEG cut at 50%, 70% and by one byte are refused;
all 12 fixtures read the same line counts as before. **Open:** the Tesseract engine has no such check
(NOT TESTED there), and other formats (HEIC, TIFF, WebP) are left to ImageIO.

**`ocr_status` for Agent 4 (D-16/D-17).** New Tauri command, registered in `lib.rs`; `visionStatus()` in
`nativeEngines.ts` wraps it. Returns `{ phase: "idle" | "preparing" | "ready" | "failed" | "unavailable", compilerBusy: boolean }`.
`idle` = preparation not started in this run (call `ocr_prepare` to start it); `unavailable` = no native
engine (non-macOS). `compilerBusy` is true while the system Neural Engine compiler works, when a Vision
request would only queue. It starts nothing and costs one `ps`. Suggested use: route to Tesseract when
`phase !== "ready" || compilerBusy`. Test: `status_reports_the_preparation_and_the_compiler_without_starting_anything`. PASS.
It is not registered in any capability file because app commands need none here (the other `ocr_*`
commands are registered the same way); NOT TESTED from a running WebView.

**Vision without its embedded fallback: ready.** `appleVisionDesktopEngine()` with no argument never touches
Tesseract. When Vision answers `ocr_preparing`, `ocr_busy` or `engine_unavailable`, every page is reported as
`engine_unavailable` (the orchestrator's "pass over, not a fault") and no further page is sent. A deadline
(`ocr_timeout`, or the adapter's own 20 s) and `ocr_crashed` stay `recognition_failed` (counts toward the
breaker); after a deadline no further page is sent either. Tests in `test/desktopOcr.test.ts`. PASS.
**Lead/Agent 4: `VISION_EMBEDS_TESSERACT_FALLBACK` can be set to false.** NOT TESTED by me with the flag
flipped (the file is Agent 4's). The embedded-fallback mode still works unchanged for as long as the flag is true.

## 6. Open items and requests

- Cold first use now costs 2 s per document (`PREPARE_GRACE`), not 18 s. Under heavy load a warm
  preparation can take longer than 2 s (a warm read took up to 8 s at load ~25); the first document then
  goes to Tesseract.
- Abandoned `*.tmp.<pid>_*.bundle` folders in the e5rt caches are never cleaned, by macOS or by us
  (`billieweather` had 155 MB). We now rarely kill a compiling process, but I did not add cleanup of a
  system cache folder.
- **One process per page.** Each page pays process start and model load (~0.3-1 s warm). A long-lived
  worker would be faster, but it would need a protocol and its own hang handling. Not done.
- **For Agent 4 (orchestrator):** `ocr_preparing` now also means "the system compiler is busy"; do not
  count it toward a circuit breaker, count `ocr_timeout`. Tesseract now returns `engine_unavailable` (assets
  missing or corrupt, permanent for the run) and `too_large`. Map native codes as `ocr_timeout`→`recognize_timeout`,
  `ocr_preparing`→`init_timeout`, `ocr_busy`→`queue_full`, `engine_unavailable`→`unavailable`,
  `ocr_crashed`→`crashed`, `cancelled`→`cancelled`, others→`recognize_failed`. `VISION_NOT_ANSWERING`
  is exported from `nativeEngines.ts`. When the orchestrator takes over fallback, construct
  `appleVisionDesktopEngine()` without a fallback argument: it then returns per-page errors only, with the native code in
  the message. A circuit breaker should open on repeated `VISION_NOT_ANSWERING` codes.
- Concurrency of two workers was measured warm only; with a cold cache they queue in the OS (the preparation
  covers that).
- Self-limit of 20 s and the preparation's stdin watch are unchanged and covered by the existing tests.
- Lead: the shared `src-tauri/target` held build-script outputs pointing to a deleted snapshot
  (`/private/tmp/billie-roadmap.*`), which broke `cargo test`. I ran `cargo clean -p tauri-plugin-billie-ocr`
  and `-p tauri-plugin-sql` (rebuilt fine). Whoever builds from snapshots should use their own `CARGO_TARGET_DIR`.
- Lead / Agent 6: the Chromium real suite reports "skipped" rather than failing when Playwright's
  browser revision is missing. Run it with `BILLIE_TEST_CHROMIUM_CHANNEL=chrome` here, or have the
  acceptance matrix treat a skip as NOT TESTED.
- `ANECompilerService` stalls are system-wide. Agents 3 and 6 running Vision benchmarks with new
  executable names start cold compiles that stall every Vision client on this Mac, including the Dev
  app and other agents' tests, for minutes. Reuse one executable name (as `test/ocr/realEngine.ts`
  does with `billie-vision-cli`) and do not read Vision latency taken during such a window as a
  regression.
- Disk: free space stayed between 4.9 and 5.7 GB during my builds (watchdog at 4.4 GB, never triggered).

## Commits

- `e4c0416`: bounded stop and reap, process groups, queueing, structured codes, orphan race, `_exit`,
  Vision-unavailable real test (sections 3-5).
- `23fbcfa`: long-lived preparation with progress detection, compiler-busy fast fallback, Tesseract
  pixel limit and fail-fast model load, pdf.js image limit, browser.real BLOCKED instead of a silent skip.
- The commit after it (message starting "OCR: shared 50 MP"): shared document policy in Tesseract,
  pdfRaster and Vision (checked before decode), truncated PNG/JPEG refused by Vision, `ocr_status`,
  fallback-free Vision page codes (section 8).
