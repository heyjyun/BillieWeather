#![cfg(target_os = "macos")]

use serde_json::Value;
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command};

async fn real_vision(bytes: &[u8]) -> Value {
    let mut child = Command::new(env!("CARGO_BIN_EXE_billieweather"))
        .args(["--billie-vision-worker", "en-US,zh-Hans,zh-Hant", "1"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let output = tokio::time::timeout(Duration::from_secs(18), async {
        stdin.write_all(bytes).await.unwrap();
        drop(stdin);
        child.wait_with_output().await.unwrap()
    })
    .await
    .expect("Apple Vision worker exceeded the application deadline");
    assert!(output.status.success());
    serde_json::from_slice(&output.stdout).unwrap()
}

/// The app prepares the models first (src/ocr/preparation.rs): the first read under a process
/// identity compiles the models, which takes longer than one recognition may.
async fn prepare() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_billieweather"))
        .arg("--billie-vision-prepare")
        .stdin(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let _open = child.stdin.take();
    let status = tokio::time::timeout(Duration::from_secs(305), child.wait())
        .await
        .expect("preparation exceeded its own limit")
        .unwrap();
    assert!(status.success());
}

#[test]
fn preparation_stops_when_the_app_is_gone() {
    tauri::async_runtime::block_on(async {
        let mut child = Command::new(env!("CARGO_BIN_EXE_billieweather"))
            .arg("--billie-vision-prepare")
            .stdin(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        drop(child.stdin.take());
        // Two threads race in run_prepare: the stdin-EOF watcher calls _exit(SELF_STOPPED), while the main
        // thread may finish recognize() first (warm models) and return Ok, exiting 0. Both end the process,
        // so the intent is only that an orphan never lingers; the exit status is not asserted.
        let status = tokio::time::timeout(Duration::from_secs(5), child.wait()).await.expect("orphan kept running");
        status.unwrap();
    });
}

/// The app quit or crashed while a worker ran: the worker notices its parent is gone and stops
/// itself (src/ocr/vision_process.rs `stop_after`), although its input stays open.
#[test]
fn a_worker_whose_app_is_gone_stops_itself() {
    use std::io::{BufRead, BufReader};
    let alive = |pid: &str| std::process::Command::new("/bin/kill").args(["-0", pid]).stderr(Stdio::null()).status().unwrap().success();
    // The shell stands in for the app: it starts the worker, which inherits this test's open stdin, and waits.
    // `0<&0` is required: a non-interactive shell gives a background job /dev/null as its input unless the
    // input is redirected explicitly, and a worker reading an empty image ends at once ("too_large"). Without
    // it this test only passed when the worker happened to start more slowly than the 500 ms check below.
    let mut app = std::process::Command::new("/bin/sh")
        .args(["-c", r#""$0" --billie-vision-worker en-US 1 0<&0 > /dev/null & echo $!; wait"#, env!("CARGO_BIN_EXE_billieweather")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(app.stdout.take().unwrap()).read_line(&mut line).unwrap();
    let worker = line.trim().to_owned();
    std::thread::sleep(Duration::from_millis(500));
    assert!(alive(&worker), "the worker should still be waiting for its image");
    app.kill().unwrap(); // the app crashes; the worker's input (this test's pipe) stays open
    app.wait().unwrap();
    let started = std::time::Instant::now();
    while alive(&worker) {
        assert!(started.elapsed() < Duration::from_secs(2), "an orphaned worker kept running");
        std::thread::sleep(Duration::from_millis(20));
    }
    eprintln!("orphaned worker stopped {} ms after its app died", started.elapsed().as_millis());
    drop(app.stdin.take());
}

#[test]
fn recognizes_a_synthetic_statement_through_ffi_and_recovers_after_bad_input() {
    tauri::async_runtime::block_on(async {
        prepare().await;
        let bad = real_vision(b"not an image").await;
        assert_eq!(bad["errors"][0]["code"], "decode_failed");

        let image = include_bytes!("../../test/ocr-fixtures/us-debit-credit.png");
        let result = real_vision(image).await;
        assert_eq!(result["engine"]["id"], "apple-vision");
        let lines: Vec<&str> = result["pages"][0]["lines"]
            .as_array()
            .unwrap()
            .iter()
            .map(|line| line["text"].as_str().unwrap())
            .collect();
        assert!(lines.contains(&"Synthetic Bank"), "{lines:?}");
        assert!(lines.contains(&"1,286.04"), "{lines:?}");
    });
}

#[test]
fn an_unknown_worker_argument_never_opens_the_app() {
    let status = std::process::Command::new(env!("CARGO_BIN_EXE_billieweather"))
        .arg("--billie-not-a-worker")
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(2));
}
