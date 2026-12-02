//! What macOS's Neural Engine compiler is doing, so a long model compile can be told apart from a
//! hung Vision call. Facts measured on Darwin 27.2 (docs/handoff/ocr/agent-1-recovery.md):
//! - Every Vision text recognition, even with a warm cache, makes a synchronous XPC call to the one
//!   system `ANECompilerService` (`e5rt_e5_compiler_compile`). While that service compiles for any
//!   process on the Mac (ours, another app, another identity), every Vision client waits behind it,
//!   for minutes if the compile is long.
//! - A compile in progress for a process writes `<hash>.tmp.<pid>_<n>.bundle` into
//!   `~/Library/Caches/<identity>/com.apple.e5rt.e5bundlecache/<OS build>/<model>/`. A killed client
//!   leaves that folder behind and its compile is lost.
use std::{fs, path::PathBuf, process::Command};

/// `ps` reports a decaying CPU average; above this the compiler is working for someone.
const BUSY_CPU: f32 = 20.0;

/// True while the system Neural Engine compiler is busy, so any Vision call would queue behind it.
pub fn compiler_busy() -> bool {
    let Ok(output) = Command::new("/bin/ps").args(["-A", "-o", "%cpu=,comm="]).output() else { return false };
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter(|line| line.contains("ANECompilerService"))
        .filter_map(|line| line.split_whitespace().next()?.parse::<f32>().ok())
        .sum::<f32>()
        >= BUSY_CPU
}

/// True while process `pid` has a model compile of its own in progress.
pub fn compiling(pid: u32) -> bool {
    let Some(home) = std::env::var_os("HOME") else { return false };
    let marker = format!(".tmp.{pid}_");
    let Ok(identities) = fs::read_dir(PathBuf::from(home).join("Library/Caches")) else { return false };
    let entries = |path: PathBuf| fs::read_dir(path).into_iter().flatten().flatten();
    identities.flatten().any(|identity| {
        entries(identity.path().join("com.apple.e5rt.e5bundlecache"))
            .flat_map(|build| entries(build.path()))
            .flat_map(|model| entries(model.path()))
            .any(|bundle| bundle.file_name().to_string_lossy().contains(&marker))
    })
}

/// Progress for a preparation process: its own compile, or the system compiler it waits for.
pub fn progressing(pid: u32) -> bool {
    compiling(pid) || compiler_busy()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_compiler_state_without_failing() {
        // The state itself depends on the machine; both probes must answer quickly and never panic.
        let started = std::time::Instant::now();
        let _ = compiler_busy();
        assert!(!compiling(std::process::id()), "this test process compiles no model");
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
    }
}
