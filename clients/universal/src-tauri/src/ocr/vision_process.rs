//! Apple Vision runs in a child process of the same signed app (`--billie-vision-worker`), one
//! process per page. A Vision call cannot be interrupted from inside, so the process is the unit
//! that can be stopped: every request has one deadline, cancellation stops the worker at once,
//! and a stopped worker is reaped (or handed to tokio's orphan reaper) before the request returns.
//!
//! Errors returned to the frontend (src/services/ocr/nativeEngines.ts), all plain strings:
//! - `cancelled`: the caller cancelled (before dispatch, while queued, or while running);
//! - `ocr_timeout`: the deadline passed with the compiler idle: Vision itself did not answer (hung);
//! - `ocr_preparing`: the models are being compiled: the one-time preparation is still running after
//!   PREPARE_GRACE, or the system Neural Engine compiler is busy (src/ocr/ane.rs), so Vision would only
//!   queue; also a worker that timed out while that compiler was busy;
//! - `ocr_busy`: too many requests are already running or queued;
//! - `engine_unavailable`: Vision could not be prepared in this run (preparation failed twice);
//! - `ocr_crashed`: the worker died from a signal (Vision crashed);
//! - `recognition_failed`, `too_large`: everything else.
//!
//! Four of them mean "Vision is not answering now" (`VISION_NOT_ANSWERING` in nativeEngines.ts):
//! `ocr_timeout`, `ocr_preparing`, `ocr_busy` and `engine_unavailable`. The caller then reads the whole
//! document with the on-device fallback engine. `cancelled` ends the request without a fallback, and
//! `ocr_crashed`, `recognition_failed` and `too_large` concern one page.
use super::{
    preparation::{Phase, Preparation},
    recognize, MAX_IMAGE_BYTES,
};
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    sync::Arc,
    io::{self, Read},
    os::unix::process::ExitStatusExt,
    process::{ExitStatus, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    sync::{oneshot, Semaphore},
};

const DEADLINE: Duration = Duration::from_secs(18);
/// How long a request waits for a preparation that is still running. A warm preparation takes
/// 0.4-0.6 s; one still running after this is compiling, and the request is read by the fallback.
const PREPARE_GRACE: Duration = Duration::from_secs(2);
/// Orphan protection: a worker stops itself shortly after the app would have stopped it.
const WORKER_LIMIT: Duration = Duration::from_secs(20);
/// Exit status of a worker that stopped itself at WORKER_LIMIT or because the app was gone.
const SELF_STOPPED: i32 = 3;
const MAX_RESULT_BYTES: u64 = 16 * 1024 * 1024;
/// Workers reading at the same time. Separate processes; once the models are compiled, Vision
/// serves them in parallel (measured: 3 concurrent warm workers, no failures). Two keeps two
/// screens, or a document and a receipt, from failing each other without loading the Mac.
const MAX_WORKERS: usize = 2;
/// Requests accepted at once, running or queued. More are refused with `ocr_busy`.
const MAX_PENDING: usize = 8;
/// After SIGTERM, how long the worker's process group gets before SIGKILL.
const TERM_GRACE: Duration = Duration::from_millis(250);
/// After SIGKILL, how long a request waits to reap the worker. A process inside an uninterruptible
/// kernel call (a Neural Engine driver request, for example) dies only when that call returns;
/// waiting for it without a bound kept the request, and with it every later one, stuck forever.
/// Past this limit the dropped `Child` is reaped later by tokio's orphan reaper.
const REAP_LIMIT: Duration = Duration::from_secs(2);
/// Synthetic text, read only to make the system load (and once, compile) the Vision models.
const PREPARE_IMAGE: &[u8] = include_bytes!("../../ocr-apple/prepare.png");
const PREPARE_LANGUAGES: &str = "en-US,zh-Hans,zh-Hant";

/// How worker processes are started: this app's own executable, or (tests only) a shell script
/// that stands in for Vision, so hangs, crashes and slow workers are reproducible.
#[derive(Clone)]
enum Launcher {
    CurrentExe,
    #[cfg(test)]
    Shell(String),
}

impl Launcher {
    fn command(&self, args: &[&str]) -> Option<Command> {
        let mut command = match self {
            Launcher::CurrentExe => Command::new(std::env::current_exe().ok()?),
            #[cfg(test)]
            Launcher::Shell(script) => {
                let mut command = Command::new("/bin/sh");
                command.args(["-c", script.as_str(), "sh"]);
                command
            }
        };
        // Its own process group, so stopping it also stops anything it started.
        command.args(args).process_group(0).kill_on_drop(true);
        Some(command)
    }
}

#[derive(Clone, Copy)]
struct Limits {
    deadline: Duration,
    workers: usize,
    pending: usize,
}

/// Whether the system Neural Engine compiler is busy (src/ocr/ane.rs `compiler_busy`).
type Busy = Arc<dyn Fn() -> bool + Send + Sync>;

pub struct VisionJobs {
    jobs: Mutex<Jobs>,
    slots: Semaphore,
    preparation: Preparation,
    launcher: Launcher,
    limits: Limits,
    compiler_busy: Busy,
}

impl Default for VisionJobs {
    fn default() -> Self {
        Self::new(
            Launcher::CurrentExe,
            Preparation::default(),
            Limits { deadline: DEADLINE, workers: MAX_WORKERS, pending: MAX_PENDING },
            Arc::new(super::ane::compiler_busy),
        )
    }
}

#[derive(Default)]
struct Jobs {
    /// Running or queued requests, with the sender that cancels each.
    pending: HashMap<String, Option<oneshot::Sender<()>>>,
    cancelled: VecDeque<String>,
}

struct PendingJob<'a>(&'a VisionJobs, String);

impl Drop for PendingJob<'_> {
    fn drop(&mut self) {
        self.0.jobs.lock().unwrap().pending.remove(&self.1);
    }
}

fn valid_job(id: &str) -> bool {
    id.len() == 36 && id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
}

impl VisionJobs {
    fn new(launcher: Launcher, preparation: Preparation, limits: Limits, compiler_busy: Busy) -> Self {
        Self { jobs: Mutex::default(), slots: Semaphore::new(limits.workers), preparation, launcher, limits, compiler_busy }
    }

    async fn compiler_busy(&self) -> bool {
        let busy = self.compiler_busy.clone();
        tauri::async_runtime::spawn_blocking(move || busy()).await.unwrap_or(false)
    }

    pub fn cancel(&self, id: &str) {
        if !valid_job(id) {
            return;
        }
        let mut jobs = self.jobs.lock().unwrap();
        if let Some(sender) = jobs.pending.get_mut(id) {
            if let Some(sender) = sender.take() {
                let _ = sender.send(());
            }
        } else if !jobs.cancelled.iter().any(|cancelled| cancelled == id) {
            // Cancellation IPC may arrive before recognition is dispatched.
            if jobs.cancelled.len() == 16 {
                jobs.cancelled.pop_front();
            }
            jobs.cancelled.push_back(id.to_owned());
        }
    }

    fn start(&self, id: &str) -> Result<(PendingJob<'_>, oneshot::Receiver<()>), &'static str> {
        if !valid_job(id) {
            return Err("recognition_failed");
        }
        let mut jobs = self.jobs.lock().unwrap();
        if let Some(index) = jobs.cancelled.iter().position(|cancelled| cancelled == id) {
            jobs.cancelled.remove(index);
            return Err("cancelled");
        }
        if jobs.pending.contains_key(id) {
            return Err("recognition_failed");
        }
        if jobs.pending.len() >= self.limits.pending {
            return Err("ocr_busy");
        }
        let (send, receive) = oneshot::channel();
        jobs.pending.insert(id.to_owned(), Some(send));
        Ok((PendingJob(self, id.to_owned()), receive))
    }

    /// Starts preparing the models if that has not happened in this run. Returns at once.
    pub fn prepare(&self) -> tokio::sync::watch::Receiver<Phase> {
        let launcher = self.launcher.clone();
        self.preparation.ensure(move || launcher.command(&["--billie-vision-prepare"]))
    }

    /// For `ocr_status`: the preparation's phase ("idle" before it was started) and whether the system
    /// compiler is busy. Starts nothing; costs one `ps` (~10-20 ms).
    pub async fn status(&self) -> (&'static str, bool) {
        let phase = match self.preparation.phase() {
            None => "idle",
            Some(Phase::Running) => "preparing",
            Some(Phase::Ready) => "ready",
            Some(Phase::Failed) => "failed",
        };
        (phase, self.compiler_busy().await)
    }

    pub async fn recognize(&self, id: &str, bytes: &[u8], languages: &str, page: i32) -> Result<Value, String> {
        let (_pending, mut cancelled) = self.start(id)?;
        // One deadline covers waiting for the preparation, for a free worker slot, and reading.
        let deadline = Instant::now() + self.limits.deadline;
        let left = || deadline.saturating_duration_since(Instant::now());
        ready(self.prepare(), &mut cancelled, PREPARE_GRACE.min(left())).await?;
        // A worker started now would only queue behind the system compiler (minutes, at times).
        if self.compiler_busy().await {
            return Err("ocr_preparing".into());
        }
        let _slot = tokio::select! {
            biased;
            _ = &mut cancelled => return Err("cancelled".into()),
            slot = tokio::time::timeout(left(), self.slots.acquire()) => match slot {
                Ok(Ok(slot)) => slot,
                _ => return Err("ocr_busy".into()),
            },
        };
        let page = page.to_string();
        let mut child = self
            .launcher
            .command(&["--billie-vision-worker", languages, &page])
            .ok_or("recognition_failed")?
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "recognition_failed")?;
        let result = match supervise(&mut child, bytes, cancelled, left()).await {
            // Waiting behind a compile is not a hung Vision; the caller may count them differently.
            Err("ocr_timeout") if self.compiler_busy().await => return Err("ocr_preparing".into()),
            result => result?,
        };
        serde_json::from_slice(&result).map_err(|_| "recognition_failed".into())
    }
}

/// Waits for the shared preparation. Giving up here never stops the preparation itself.
async fn ready(
    mut preparation: tokio::sync::watch::Receiver<Phase>,
    cancelled: &mut oneshot::Receiver<()>,
    deadline: Duration,
) -> Result<(), &'static str> {
    let settled = async {
        match preparation.wait_for(|phase| *phase != Phase::Running).await {
            Ok(phase) if *phase == Phase::Ready => Ok(()),
            _ => Err("engine_unavailable"),
        }
    };
    tokio::select! {
        biased;
        _ = cancelled => Err("cancelled"),
        result = tokio::time::timeout(deadline, settled) => result.unwrap_or(Err("ocr_preparing")),
    }
}

async fn supervise(
    child: &mut Child,
    bytes: &[u8],
    mut cancelled: oneshot::Receiver<()>,
    deadline: Duration,
) -> Result<Vec<u8>, &'static str> {
    let result = tokio::select! {
        biased;
        _ = &mut cancelled => Err("cancelled"),
        response = tokio::time::timeout(deadline, exchange(child, bytes)) => response.unwrap_or(Err("ocr_timeout")),
    };
    if result.is_err() {
        stop(child).await;
    }
    result
}

async fn exchange(child: &mut Child, bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
    let mut stdin = child.stdin.take().expect("worker stdin is piped");
    let mut stdout = child.stdout.take().expect("worker stdout is piped").take(MAX_RESULT_BYTES + 1);
    let send = async {
        // A worker that exits without reading its input is judged by its exit status below.
        let _ = stdin.write_all(bytes).await;
        drop(stdin);
        Ok(())
    };
    let read = async {
        let mut output = Vec::new();
        stdout.read_to_end(&mut output).await.map_err(|_| "recognition_failed")?;
        if output.len() as u64 > MAX_RESULT_BYTES {
            return Err("recognition_failed");
        }
        Ok(output)
    };
    let status = async { child.wait().await.map_err(|_| "recognition_failed") };
    let ((), output, status) = tokio::try_join!(send, read, status)?;
    worker_status(status).map(|()| output)
}

fn worker_status(status: ExitStatus) -> Result<(), &'static str> {
    match (status.code(), status.signal()) {
        (Some(0), _) => Ok(()),
        (Some(SELF_STOPPED), _) => Err("ocr_timeout"),
        (None, Some(_)) => Err("ocr_crashed"),
        _ => Err("recognition_failed"),
    }
}

extern "C" {
    fn kill(pid: i32, signal: i32) -> i32;
    fn _exit(status: i32) -> !;
}
const SIGKILL: i32 = 9;
const SIGTERM: i32 = 15;

fn signal(pid: u32, signal: i32) {
    let Ok(pid) = i32::try_from(pid) else { return };
    // SAFETY: plain syscalls. The group id is the worker's pid (process_group(0)); while the worker is
    // unreaped its pid, and so its group id, cannot be reused. A process not started in its own group
    // only receives the direct signal.
    unsafe {
        kill(-pid, signal);
        kill(pid, signal);
    }
}

/// Stops a worker: SIGTERM to its process group, SIGKILL after TERM_GRACE, then reaps it within
/// REAP_LIMIT. Never waits longer than TERM_GRACE + REAP_LIMIT.
pub(super) async fn stop(child: &mut Child) {
    let Some(pid) = child.id() else { return }; // already reaped
    signal(pid, SIGTERM);
    if tokio::time::timeout(TERM_GRACE, child.wait()).await.is_ok() {
        return;
    }
    signal(pid, SIGKILL);
    // On timeout the Child is left to kill_on_drop and tokio's orphan reaper.
    let _ = tokio::time::timeout(REAP_LIMIT, child.wait()).await;
}

/// Worker entry point of the same signed app. No window, keychain or database is opened.
pub fn run_worker() -> Result<(), String> {
    stop_after(WORKER_LIMIT, false);
    let mut args = std::env::args().skip(2);
    let languages = args.next().ok_or("recognition_failed")?;
    let page = args.next().and_then(|arg| arg.parse().ok()).ok_or("recognition_failed")?;
    let mut bytes = Vec::new();
    io::stdin()
        .take(MAX_IMAGE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "recognition_failed")?;
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return Err("too_large".into());
    }
    let value = recognize(&bytes, &languages, page)?;
    serde_json::to_writer(io::stdout().lock(), &value).map_err(|_| "recognition_failed".into())
}

/// Preparation entry point of the same signed app: reads one synthetic image and reports by exit code.
pub fn run_prepare() -> Result<(), String> {
    stop_after(super::preparation::PREPARE_LIMIT, true);
    // A read that triggered a cold compile has come back without any text; the preparation then
    // starts a second process, which reads the cached models (src/ocr/preparation.rs).
    let value = recognize(PREPARE_IMAGE, PREPARE_LANGUAGES, 1)?;
    let lines = value["pages"][0]["lines"].as_array().map_or(0, Vec::len);
    if lines > 0 { Ok(()) } else { Err("recognition_failed".into()) }
}

/// Ends this worker process at its limit, or as soon as the app that started it is gone (quit or
/// crashed): Vision calls cannot be interrupted, so nothing else would stop an orphan. `_exit`, not
/// `exit`: atexit handlers and C++ destructors could block on locks held by the stuck Vision thread.
fn stop_after(limit: Duration, watch_stdin: bool) {
    let parent = std::os::unix::process::parent_id();
    thread::spawn(move || {
        let end = Instant::now() + limit;
        // A parent of 1 (launchd) means the app was already gone when this worker started.
        while Instant::now() < end && parent != 1 && std::os::unix::process::parent_id() == parent {
            thread::sleep(Duration::from_millis(250));
        }
        // SAFETY: ends the process immediately; nothing in it needs cleanup.
        unsafe { _exit(SELF_STOPPED) }
    });
    if watch_stdin {
        thread::spawn(|| {
            let _ = io::copy(&mut io::stdin(), &mut io::sink());
            unsafe { _exit(SELF_STOPPED) }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    const FIRST: &str = "22222222-2222-2222-2222-222222222222";
    const SECOND: &str = "33333333-3333-3333-3333-333333333333";
    const THIRD: &str = "44444444-4444-4444-4444-444444444444";
    const FOURTH: &str = "55555555-5555-5555-5555-555555555555";
    const RESULT: &str = r#"{"engine":{"id":"apple-vision","version":"test"},"pages":[],"errors":[]}"#;

    /// A scratch directory for one test, removed when the test ends.
    struct Scratch(PathBuf);
    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("bw-vision-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn pids(&self) -> Vec<i32> {
            std::fs::read_to_string(self.0.join("pids")).unwrap_or_default().split_whitespace().map(|pid| pid.parse().unwrap()).collect()
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn alive(pid: i32) -> bool {
        // A zombie still answers signal 0, so false also means "reaped".
        unsafe { kill(pid, 0) == 0 }
    }

    /// Waits briefly for processes that the system (launchd) reaps after their parent died.
    fn gone(pids: &[i32]) -> bool {
        let end = Instant::now() + Duration::from_secs(2);
        while Instant::now() < end {
            if pids.iter().all(|pid| !alive(*pid)) {
                return true;
            }
            thread::sleep(Duration::from_millis(20));
        }
        false
    }

    /// A stand-in worker: `--billie-vision-prepare` succeeds at once; the worker runs `body`.
    fn jobs(body: &str, limits: Limits) -> VisionJobs {
        let script = format!("case \"$1\" in --billie-vision-prepare) exit 0;; esac\n{body}");
        VisionJobs::new(Launcher::Shell(script), quiet_preparation(), limits, idle())
    }

    fn quiet_preparation() -> Preparation {
        Preparation::with_limits(Duration::from_secs(60), Duration::from_secs(60), Arc::new(|_| false))
    }

    fn idle() -> Busy {
        Arc::new(|| false)
    }

    fn limits(deadline_ms: u64) -> Limits {
        Limits { deadline: Duration::from_millis(deadline_ms), workers: MAX_WORKERS, pending: MAX_PENDING }
    }

    /// Records the worker's pid and that of a child it starts, both ignoring SIGTERM, then hangs.
    fn hang(dir: &Path) -> String {
        let pids = dir.join("pids");
        format!("trap '' TERM; echo $$ >> {0}; sleep 30 & echo $! >> {0}; wait", pids.display())
    }

    #[test]
    fn cancellation_handles_ipc_ordering_and_duplicate_ids() {
        let jobs = VisionJobs::default();
        jobs.cancel(FIRST);
        assert!(matches!(jobs.start(FIRST), Err("cancelled")));
        let (active, mut cancelled) = jobs.start(FIRST).unwrap();
        assert!(matches!(jobs.start(FIRST), Err("recognition_failed")));
        assert!(jobs.start(SECOND).is_ok(), "a second request is accepted, not refused");
        jobs.cancel(FIRST);
        assert_eq!(cancelled.try_recv(), Ok(()));
        drop(active);
        assert!(jobs.jobs.lock().unwrap().pending.is_empty());
        assert!(jobs.start(FIRST).is_ok());
    }

    #[test]
    fn a_hung_worker_is_killed_at_the_deadline_and_nothing_is_left_behind() {
        tauri::async_runtime::block_on(async {
            let scratch = Scratch::new("hang");
            let jobs = jobs(&hang(&scratch.0), limits(400));
            let started = Instant::now();
            let result = jobs.recognize(FIRST, b"image", "en-US", 1).await;
            let elapsed = started.elapsed();
            assert_eq!(result, Err("ocr_timeout".into()));
            let pids = scratch.pids();
            assert_eq!(pids.len(), 2, "the stand-in worker did not start");
            // Deadline 400 ms + SIGTERM grace 250 ms (ignored) + SIGKILL + reaping.
            assert!(elapsed < Duration::from_millis(400 + 250 + 500), "took {elapsed:?}");
            assert!(!alive(pids[0]), "the worker was not reaped");
            assert!(gone(&pids), "a process the worker started is still running");
            // The slot is free again.
            assert!(jobs.jobs.lock().unwrap().pending.is_empty());
            assert_eq!(jobs.slots.available_permits(), MAX_WORKERS);
        });
    }

    #[test]
    fn cancelling_a_running_worker_stops_it_at_once() {
        tauri::async_runtime::block_on(async {
            let scratch = Scratch::new("cancel");
            let jobs = jobs(&hang(&scratch.0), limits(10_000));
            let started = Instant::now();
            let (result, ()) = tokio::join!(jobs.recognize(FIRST, b"image", "en-US", 1), async {
                while scratch.pids().len() < 2 {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                jobs.cancel(FIRST);
            });
            let elapsed = started.elapsed();
            assert_eq!(result, Err("cancelled".into()));
            assert!(elapsed < Duration::from_secs(2), "took {elapsed:?}");
            assert!(gone(&scratch.pids()));
        });
    }

    #[test]
    fn requests_queue_for_a_worker_instead_of_failing_and_the_queue_is_bounded() {
        tauri::async_runtime::block_on(async {
            let body = format!("cat > /dev/null; sleep 0.4; printf '%s' '{RESULT}'");
            let jobs = jobs(&body, Limits { deadline: Duration::from_secs(10), workers: 2, pending: 3 });
            jobs.prepare(); // settle the stand-in preparation first, so only the workers are timed
            tokio::time::sleep(Duration::from_millis(200)).await;
            let started = Instant::now();
            let (a, b, c, d) = tokio::join!(
                jobs.recognize(FIRST, b"1", "en-US", 1),
                jobs.recognize(SECOND, b"2", "en-US", 2),
                jobs.recognize(THIRD, b"3", "en-US", 3),
                async {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    jobs.recognize(FOURTH, b"4", "en-US", 4).await
                }
            );
            let elapsed = started.elapsed();
            for result in [a, b, c] {
                assert_eq!(result.unwrap()["engine"]["id"], "apple-vision");
            }
            assert_eq!(d, Err("ocr_busy".into()), "a fourth pending request is refused clearly");
            // Two at a time: the third waited for a slot.
            assert!(elapsed >= Duration::from_millis(800), "took {elapsed:?}");
            assert!(elapsed < Duration::from_millis(2500), "took {elapsed:?}");

            // A queued request can be cancelled without ever starting a worker.
            let (a, b, c) = tokio::join!(
                jobs.recognize(FIRST, b"1", "en-US", 1),
                jobs.recognize(SECOND, b"2", "en-US", 2),
                async {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    let queued = jobs.recognize(THIRD, b"3", "en-US", 3);
                    let cancel = async {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                        jobs.cancel(THIRD);
                    };
                    let (result, ()) = tokio::join!(queued, cancel);
                    result
                }
            );
            assert!(a.is_ok() && b.is_ok());
            assert_eq!(c, Err("cancelled".into()));
        });
    }

    #[test]
    fn crashes_oversized_and_invalid_output_are_reported_and_reaped() {
        tauri::async_runtime::block_on(async {
            let crash = jobs("cat > /dev/null; kill -SEGV $$", limits(5_000));
            assert_eq!(crash.recognize(FIRST, b"x", "en-US", 1).await, Err("ocr_crashed".into()));

            let self_stopped = jobs("exit 3", limits(5_000));
            assert_eq!(self_stopped.recognize(FIRST, b"x", "en-US", 1).await, Err("ocr_timeout".into()));

            let garbage = jobs("cat > /dev/null; echo not json", limits(5_000));
            assert_eq!(garbage.recognize(FIRST, b"x", "en-US", 1).await, Err("recognition_failed".into()));

            // Endless output: refused past MAX_RESULT_BYTES, and the writer is stopped.
            let scratch = Scratch::new("flood");
            let flood = jobs(&format!("echo $$ >> {}; exec yes", scratch.0.join("pids").display()), limits(10_000));
            let started = Instant::now();
            assert_eq!(flood.recognize(FIRST, b"x", "en-US", 1).await, Err("recognition_failed".into()));
            assert!(started.elapsed() < Duration::from_secs(8));
            assert!(gone(&scratch.pids()));
        });
    }

    #[test]
    fn status_reports_the_preparation_and_the_compiler_without_starting_anything() {
        tauri::async_runtime::block_on(async {
            let jobs = VisionJobs::new(Launcher::Shell("sleep 0.3".into()), quiet_preparation(), limits(5_000), Arc::new(|| true));
            assert_eq!(jobs.status().await, ("idle", true));
            jobs.prepare();
            assert_eq!(jobs.status().await.0, "preparing");
            let mut phase = jobs.prepare();
            phase.wait_for(|phase| *phase != Phase::Running).await.unwrap();
            assert_eq!(jobs.status().await.0, "ready");
            let failed = VisionJobs::new(Launcher::Shell("exit 1".into()), quiet_preparation(), limits(5_000), idle());
            let mut phase = failed.prepare();
            phase.wait_for(|phase| *phase != Phase::Running).await.unwrap();
            assert_eq!(failed.status().await, ("failed", false));
        });
    }

    #[test]
    fn requests_fall_back_at_once_while_the_system_compiler_is_busy() {
        tauri::async_runtime::block_on(async {
            let scratch = Scratch::new("busy");
            let script = format!("case \"$1\" in --billie-vision-prepare) exit 0;; esac; echo $$ >> {}", scratch.0.join("pids").display());
            let jobs = VisionJobs::new(Launcher::Shell(script), quiet_preparation(), limits(5_000), Arc::new(|| true));
            jobs.prepare();
            tokio::time::sleep(Duration::from_millis(200)).await;
            let started = Instant::now();
            assert_eq!(jobs.recognize(FIRST, b"x", "en-US", 1).await, Err("ocr_preparing".into()));
            assert!(started.elapsed() < Duration::from_millis(500), "took {:?}", started.elapsed());
            assert!(scratch.pids().is_empty(), "no worker may start while the compiler is busy");
        });
    }

    #[test]
    fn a_timeout_while_the_compiler_is_busy_is_reported_as_preparing_not_hung() {
        tauri::async_runtime::block_on(async {
            use std::sync::atomic::{AtomicBool, Ordering};
            let busy = Arc::new(AtomicBool::new(false));
            let flag = busy.clone();
            let script = "case \"$1\" in --billie-vision-prepare) exit 0;; esac; exec sleep 30".to_owned();
            let jobs = VisionJobs::new(Launcher::Shell(script), quiet_preparation(), limits(400), Arc::new(move || flag.load(Ordering::SeqCst)));
            let (result, ()) = tokio::join!(jobs.recognize(FIRST, b"x", "en-US", 1), async {
                tokio::time::sleep(Duration::from_millis(200)).await;
                busy.store(true, Ordering::SeqCst); // the system compiler starts working for someone else
            });
            assert_eq!(result, Err("ocr_preparing".into()));
            busy.store(false, Ordering::SeqCst);
            assert_eq!(jobs.recognize(SECOND, b"x", "en-US", 1).await, Err("ocr_timeout".into()), "idle compiler: Vision itself is hung");
        });
    }

    #[test]
    fn a_failed_preparation_reports_vision_unavailable_at_once() {
        tauri::async_runtime::block_on(async {
            let jobs = VisionJobs::new(Launcher::Shell("exit 1".into()), quiet_preparation(), limits(5_000), idle());
            let started = Instant::now();
            assert_eq!(jobs.recognize(FIRST, b"x", "en-US", 1).await, Err("engine_unavailable".into()));
            assert_eq!(jobs.recognize(SECOND, b"x", "en-US", 1).await, Err("engine_unavailable".into()));
            assert!(started.elapsed() < Duration::from_secs(2));
        });
    }

    #[test]
    fn a_request_never_stops_the_preparation_it_waits_for() {
        tauri::async_runtime::block_on(async {
            let preparation = quiet_preparation();
            let sleeping = || {
                let mut command = Command::new("/bin/sleep");
                command.arg("0.6");
                Some(command)
            };
            let wait = preparation.ensure(sleeping);

            let (_keep, mut open) = oneshot::channel();
            assert_eq!(ready(wait.clone(), &mut open, Duration::from_millis(50)).await, Err("ocr_preparing"));
            let (send, mut cancelled) = oneshot::channel();
            send.send(()).unwrap();
            assert_eq!(ready(wait.clone(), &mut cancelled, DEADLINE).await, Err("cancelled"));
            // The same preparation is still running and finishes for the next request.
            assert_eq!(*wait.borrow(), Phase::Running);
            let (_keep, mut open) = oneshot::channel();
            assert_eq!(ready(preparation.ensure(sleeping), &mut open, DEADLINE).await, Ok(()));

            let failing = quiet_preparation();
            let (_keep, mut open) = oneshot::channel();
            assert_eq!(ready(failing.ensure(|| None), &mut open, DEADLINE).await, Err("engine_unavailable"));
        });
    }

    #[test]
    fn a_preparation_that_never_ends_costs_one_deadline_per_request_and_is_stopped_at_its_limit() {
        tauri::async_runtime::block_on(async {
            let scratch = Scratch::new("stuck-prepare");
            let script = format!("case \"$1\" in --billie-vision-prepare) {};; esac; cat > /dev/null; printf '%s' '{RESULT}'", hang(&scratch.0));
            // It looks busy (progress) the whole time, so only the hard limit stops it, once per attempt.
            let preparation = Preparation::with_limits(Duration::from_millis(1500), Duration::from_secs(60), Arc::new(|_| true));
            let jobs = VisionJobs::new(Launcher::Shell(script), preparation, limits(5_000), idle());
            let started = Instant::now();
            assert_eq!(jobs.recognize(FIRST, b"x", "en-US", 1).await, Err("ocr_preparing".into()));
            // The request waited only PREPARE_GRACE, not its 5 s deadline.
            assert!(started.elapsed() < PREPARE_GRACE + Duration::from_millis(500), "took {:?}", started.elapsed());
            // At its hard limit the preparation is stopped (TERM ignored, so killed) and reaped.
            while jobs.preparation.ensure(|| None).borrow().eq(&Phase::Running) {
                assert!(started.elapsed() < Duration::from_secs(8), "the stuck preparation was never stopped");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            assert!(gone(&scratch.pids()), "the stuck preparation left processes behind");
        });
    }
}
