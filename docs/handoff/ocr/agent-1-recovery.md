# Agent 1: OCR failure recovery (macOS Vision worker, Tesseract fallback)

Label `claude-fc3986bc-a1`. Status: **Stage A done**, fixes committed (hash in "Commits").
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
- Preparation: stopped the same bounded way. Its limit went from 180 s to 300 s, because the
  slowest compiles measured (146 s today, 226 s once) come close to or exceed 180 s, and a compile
  stopped near its end is lost and the second attempt starts from zero. The preparation never blocks
  recognition beyond the request's deadline (`ocr_preparing`, then Tesseract), so a longer limit costs
  only an idle process. A failed preparation now returns `engine_unavailable` at once instead of
  `recognition_failed` on every page.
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

## 6. Open items and requests

- **Cold first use still costs one deadline.** After a first install or an OS update, the first
  documents wait 18 s for `ocr_preparing`, then go to Tesseract, until the compile finishes (about
  1-2.5 min). Shortening that wait risks failing warm preparations under load (a warm read took up to 8 s
  at load ~25). Proposal for the orchestrator: remember `ocr_preparing` and skip Vision for a while.
- **One process per page.** Each page pays process start and model load (~0.3-1 s warm). A long-lived
  worker would be faster, but it would need a protocol and its own hang handling. Not done.
- **For Agent 4 (orchestrator):** map native codes as `ocr_timeout`→`recognize_timeout`,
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
- Disk: free space stayed between 4.9 and 5.7 GB during my builds (watchdog at 4.4 GB, never triggered).

## Commits

COMMITS
