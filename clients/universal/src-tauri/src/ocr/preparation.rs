//! One-time preparation of the Apple Vision text models, once per app run.
//!
//! The first recognition under an app identity makes macOS compile the models for the Neural
//! Engine (src/ocr/ane.rs): 34-54 s on an idle Mac, 107-146 s with other work running, then cached
//! per bundle identifier and OS build, so it is expected after a first install or a system update.
//! While the system compiler works for anyone else, every Vision call waits, for minutes at times
//! (35+ minutes observed while several test runs compiled). A process stopped mid-compile throws the
//! work away and the next one starts again from zero.
//!
//! So one long-lived preparation process per run warms the models, and it is never stopped while it
//! makes progress: while it compiles itself, or while the system compiler it waits for is busy. It is
//! stopped only when nothing has progressed for STALL_LIMIT (hung), or at the hard PREPARE_LIMIT.
//! Requests never wait for it beyond a short grace and never stop it: they are read by the on-device
//! fallback engine meanwhile (src/ocr/vision_process.rs).
use std::{
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{process::Command, sync::watch};

/// Hard bound for one preparation process; reached only if the system compiler stays busy that long.
pub const PREPARE_LIMIT: Duration = Duration::from_secs(20 * 60);
/// No compile of its own and an idle system compiler for this long: the preparation is hung.
pub const STALL_LIMIT: Duration = Duration::from_secs(60);
/// Processes per run. The second starts at once after a failure: the read that triggers a cold compile
/// has come back without any text, while a new process right after it read the cached models.
const MAX_ATTEMPTS: u32 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Running,
    Ready,
    Failed,
}

/// Whether the preparation process with this pid is making progress (src/ocr/ane.rs `progressing`).
pub type Progress = Arc<dyn Fn(u32) -> bool + Send + Sync>;

#[derive(Clone)]
pub struct Preparation {
    phase: Arc<Mutex<Option<watch::Receiver<Phase>>>>,
    limit: Duration,
    stall: Duration,
    progress: Progress,
}

impl Default for Preparation {
    fn default() -> Self {
        Self::with_limits(PREPARE_LIMIT, STALL_LIMIT, Arc::new(super::ane::progressing))
    }
}

impl Preparation {
    pub fn with_limits(limit: Duration, stall: Duration, progress: Progress) -> Self {
        Self { phase: Arc::default(), limit, stall, progress }
    }

    /// The phase without starting anything; None until the first `ensure` of this run.
    pub fn phase(&self) -> Option<Phase> {
        self.phase.lock().unwrap().as_ref().map(|phase| *phase.borrow())
    }

    /// Starts the preparation, or joins the one that runs or finished in this run. `command` makes
    /// one preparation process and is called once per attempt.
    pub fn ensure(&self, command: impl Fn() -> Option<Command> + Send + 'static) -> watch::Receiver<Phase> {
        let mut phase = self.phase.lock().unwrap();
        if let Some(phase) = &*phase {
            return phase.clone();
        }
        let (send, receive) = watch::channel(Phase::Running);
        *phase = Some(receive.clone());
        let (limit, stall, progress) = (self.limit, self.stall, self.progress.clone());
        tauri::async_runtime::spawn(async move {
            let mut ready = false;
            for _ in 0..MAX_ATTEMPTS {
                ready = match command() {
                    Some(command) => run(command, limit, stall, &progress).await,
                    None => false,
                };
                if ready {
                    break;
                }
            }
            let _ = send.send(if ready { Phase::Ready } else { Phase::Failed });
        });
        receive
    }
}

async fn run(mut command: Command, limit: Duration, stall: Duration, progress: &Progress) -> bool {
    // stdin stays open for as long as this process lives: the worker stops when it closes.
    let Ok(mut child) = command.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true).spawn() else {
        return false;
    };
    let _open = child.stdin.take();
    let Some(pid) = child.id() else { return false };
    let check = (stall / 4).min(Duration::from_secs(2));
    let started = Instant::now();
    let mut progressed = started;
    loop {
        if let Ok(status) = tokio::time::timeout(check, child.wait()).await {
            return status.is_ok_and(|status| status.success());
        }
        let probe = progress.clone();
        if tauri::async_runtime::spawn_blocking(move || probe(pid)).await.unwrap_or(false) {
            progressed = Instant::now();
        }
        if progressed.elapsed() >= stall || started.elapsed() >= limit {
            // Bounded: a preparation stuck in the kernel must not keep the phase "Running" forever.
            super::vision_process::stop(&mut child).await;
            return false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn shell(script: &str) -> Option<Command> {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]);
        Some(command)
    }

    fn preparation(limit_ms: u64, stall_ms: u64, progress: bool) -> Preparation {
        Preparation::with_limits(Duration::from_millis(limit_ms), Duration::from_millis(stall_ms), Arc::new(move |_| progress))
    }

    async fn settled(mut phase: watch::Receiver<Phase>) -> Phase {
        tokio::time::timeout(Duration::from_secs(10), phase.wait_for(|phase| *phase != Phase::Running))
            .await
            .expect("preparation never settled")
            .map(|phase| *phase)
            .unwrap()
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bw-prepare-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn alive(pid: &str) -> bool {
        std::process::Command::new("/bin/kill").args(["-0", pid.trim()]).stderr(Stdio::null()).status().unwrap().success()
    }

    #[test]
    fn many_requests_share_one_preparation() {
        tauri::async_runtime::block_on(async {
            let dir = scratch("share");
            let script = format!("mktemp {}/run.XXXXXX; sleep 0.2", dir.display());
            let preparation = preparation(5_000, 5_000, false);
            let waits: Vec<_> = (0..5).map(|_| { let script = script.clone(); preparation.ensure(move || shell(&script)) }).collect();
            for wait in waits {
                assert_eq!(settled(wait).await, Phase::Ready);
            }
            assert_eq!(settled(preparation.ensure(move || shell(&script))).await, Phase::Ready);
            assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
            std::fs::remove_dir_all(&dir).unwrap();
        });
    }

    #[test]
    fn a_failed_attempt_is_retried_at_once_in_a_new_process_and_then_never_again() {
        tauri::async_runtime::block_on(async {
            // First process fails (as after a cold compile), the second succeeds.
            let dir = scratch("retry");
            let script = format!("mktemp {0}/run.XXXXXX > /dev/null; [ $(ls {0} | wc -l) -ge 2 ]", dir.display());
            assert_eq!(settled(preparation(5_000, 5_000, false).ensure(move || shell(&script))).await, Phase::Ready);
            assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);

            // Crashes twice: Failed, and no third process even when asked again.
            let crash = preparation(5_000, 5_000, false);
            assert_eq!(settled(crash.ensure(|| shell("kill -9 $$"))).await, Phase::Failed);
            assert_eq!(settled(crash.ensure(|| shell("exit 0"))).await, Phase::Failed);
            std::fs::remove_dir_all(&dir).unwrap();
        });
    }

    #[test]
    fn a_hung_preparation_is_stopped_after_the_stall_limit_and_nothing_is_left() {
        tauri::async_runtime::block_on(async {
            let dir = scratch("hung");
            let script = format!("trap '' TERM; echo $$ >> {}/pids; exec sleep 30", dir.display());
            let started = Instant::now();
            assert_eq!(settled(preparation(60_000, 300, false).ensure(move || shell(&script))).await, Phase::Failed);
            // Two attempts, each stopped after ~300 ms without progress (+250 ms TERM grace).
            assert!(started.elapsed() < Duration::from_secs(3), "took {:?}", started.elapsed());
            let pids = std::fs::read_to_string(dir.join("pids")).unwrap();
            assert_eq!(pids.lines().count(), 2);
            assert!(pids.lines().all(|pid| !alive(pid)), "a stuck preparation is still running");
            std::fs::remove_dir_all(&dir).unwrap();
        });
    }

    #[test]
    fn a_preparation_that_makes_progress_is_never_stopped_by_the_stall_limit() {
        tauri::async_runtime::block_on(async {
            // Compiling (progress) for 1.2 s, four times the stall limit, then done: Ready, not killed.
            assert_eq!(settled(preparation(60_000, 300, true).ensure(|| shell("sleep 1.2"))).await, Phase::Ready);
            // A compile that never ends is still bounded by the hard limit.
            let started = Instant::now();
            assert_eq!(settled(preparation(800, 300, true).ensure(|| shell("exec sleep 30"))).await, Phase::Failed);
            assert!(started.elapsed() < Duration::from_secs(4));
        });
    }
}
