//! The loopback redirect of "Sign in with Google" on desktop (RFC 8252 section 7.3,
//! docs/architecture/google-sign-in-binding.md).
//!
//! The identity service's Google callback forwards the system browser to
//! `http://127.0.0.1:<port>/google/callback?state=...&code=...` on the computer the browser runs on. This
//! listener is how the authorization code reaches the app that started the flow, and nobody else: someone
//! who starts a flow elsewhere and sends the Google link to this person never receives the code.
//!
//! What it does, and nothing more:
//! - binds 127.0.0.1 only, on a port the system picks, for one flow at a time;
//! - answers only `GET /google/callback` whose `state` is the one the web view is waiting for (anything else
//!   gets 404 and is ignored, so another page or program cannot end or feed the flow);
//! - hands `code` (or Google's `error`) to the web view, which redeems it with the PKCE verifier it holds;
//! - finally sends the browser tab on to the identity service's result page (or shows a plain line).
//!
//! No secret is kept here: the code is useless without the verifier, which never leaves the web view except
//! to the identity service. Standard library only.
#![cfg_attr(not(desktop), allow(dead_code))]

use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const CALLBACK_PATH: &str = "/google/callback";
/// A little longer than the identity service keeps a flow (10 minutes).
const WAIT_LIMIT: Duration = Duration::from_secs(11 * 60);
const POLL: Duration = Duration::from_millis(40);
const READ_LIMIT: Duration = Duration::from_secs(3);
const MAX_REQUEST: usize = 8 * 1024;
const MAX_VALUE: usize = 2048;

/// What Google sent back for this app's flow.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Returned {
    pub code: Option<String>,
    pub error: Option<String>,
}

struct Session {
    port: u16,
    listener: Option<TcpListener>,
    cancel: Arc<AtomicBool>,
    /// The browser's connection, kept open until the web view says where the tab should go.
    browser: Option<TcpStream>,
}

#[derive(Default)]
pub struct Loopback(Mutex<Option<Session>>);

impl Loopback {
    /// Starts listening for one flow. An earlier flow's listener is closed.
    pub fn start(&self) -> Result<u16, String> {
        let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0))).map_err(|_| "loopback_unavailable".to_string())?;
        listener.set_nonblocking(true).map_err(|_| "loopback_unavailable".to_string())?;
        let port = listener.local_addr().map_err(|_| "loopback_unavailable".to_string())?.port();
        let mut guard = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(previous) = guard.take() {
            previous.cancel.store(true, Ordering::SeqCst);
        }
        *guard = Some(Session { port, listener: Some(listener), cancel: Arc::new(AtomicBool::new(false)), browser: None });
        Ok(port)
    }

    /// Blocks until the browser arrives with this flow's `state` (or the flow is cancelled or runs out of time).
    pub fn wait(&self, port: u16, state: &str, limit: Duration) -> Result<Returned, String> {
        if state.is_empty() || state.len() > MAX_VALUE {
            return Err("invalid_state".into());
        }
        let (listener, cancel) = {
            let mut guard = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            match guard.as_mut() {
                Some(session) if session.port == port => (session.listener.take().ok_or("already_waiting")?, session.cancel.clone()),
                _ => return Err("not_started".into()),
            }
        };
        let deadline = Instant::now() + limit;
        loop {
            if cancel.load(Ordering::SeqCst) {
                return Err("cancelled".into());
            }
            if Instant::now() >= deadline {
                return Err("timeout".into());
            }
            match listener.accept() {
                Ok((mut stream, peer)) => {
                    if !peer.ip().is_loopback() {
                        continue;
                    }
                    match read_request(&mut stream).and_then(|head| parse(&head, port, state)) {
                        Some(returned) => {
                            let mut guard = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                            match guard.as_mut() {
                                Some(session) if session.port == port && !cancel.load(Ordering::SeqCst) => session.browser = Some(stream),
                                _ => {
                                    respond(&mut stream, "200 OK", None);
                                    return Err("cancelled".into());
                                }
                            }
                            return Ok(returned);
                        }
                        // Not this flow's return (a probe, a stale tab, another program): say nothing useful, keep waiting.
                        None => respond(&mut stream, "404 Not Found", None),
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(POLL),
                Err(_) => std::thread::sleep(POLL),
            }
        }
    }

    /// Sends the browser tab on to `location` (the identity service's result page) and ends the session.
    pub fn finish(&self, port: u16, location: Option<&str>) {
        let session = {
            let mut guard = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            match guard.as_ref() {
                Some(session) if session.port == port => guard.take(),
                _ => None,
            }
        };
        if let Some(mut session) = session {
            session.cancel.store(true, Ordering::SeqCst);
            if let Some(mut stream) = session.browser.take() {
                match location.filter(|value| safe_location(value)) {
                    Some(target) => respond(&mut stream, "302 Found", Some(target)),
                    None => respond(&mut stream, "200 OK", None),
                }
            }
        }
    }

    /// Stops whatever flow is listening (the person cancelled, or the screen went away).
    pub fn cancel(&self) {
        let session = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take();
        if let Some(mut session) = session {
            session.cancel.store(true, Ordering::SeqCst);
            if let Some(mut stream) = session.browser.take() {
                respond(&mut stream, "200 OK", None);
            }
        }
    }
}

/// Only an http(s) address without control characters goes into a Location header.
fn safe_location(value: &str) -> bool {
    value.len() <= MAX_VALUE
        && (value.starts_with("https://") || value.starts_with("http://localhost:") || value.starts_with("http://127.0.0.1:"))
        && value.bytes().all(|byte| (0x21..0x7f).contains(&byte))
}

fn read_request(stream: &mut TcpStream) -> Option<String> {
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(READ_LIMIT)).ok()?;
    stream.set_write_timeout(Some(READ_LIMIT)).ok()?;
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    // One deadline for the whole request head, not per read: a local program trickling a byte at a time must
    // not hold this single-threaded listener and keep the real browser return waiting.
    let deadline = Instant::now() + READ_LIMIT;
    while !buffer.windows(4).any(|window| window == b"\r\n\r\n") {
        if buffer.len() > MAX_REQUEST {
            return None;
        }
        let remaining = deadline.checked_duration_since(Instant::now()).filter(|left| !left.is_zero())?;
        stream.set_read_timeout(Some(remaining)).ok()?;
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return None,
            Ok(read) => buffer.extend_from_slice(&chunk[..read]),
        }
    }
    String::from_utf8(buffer).ok()
}

/// `GET /google/callback?state=<expected>&code=...` addressed to this listener -> what Google returned.
pub fn parse(head: &str, port: u16, expected_state: &str) -> Option<Returned> {
    let mut lines = head.split("\r\n");
    let mut request = lines.next()?.split(' ');
    let (method, target, version) = (request.next()?, request.next()?, request.next()?);
    if method != "GET" || !version.starts_with("HTTP/1.") || request.next().is_some() {
        return None;
    }
    // The browser was sent to 127.0.0.1:<port>; a page that reached this port under another name is not it.
    let host = lines.find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case("host").then(|| value.trim().to_string())
    })?;
    if host != format!("127.0.0.1:{port}") {
        return None;
    }
    let (path, query) = target.split_once('?')?;
    if path != CALLBACK_PATH {
        return None;
    }
    let (mut state, mut code, mut error) = (None, None, None);
    for pair in query.split('&') {
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        let slot = match name {
            "state" => &mut state,
            "code" => &mut code,
            "error" => &mut error,
            _ => continue,
        };
        if slot.is_some() {
            return None; // a repeated parameter is not something the identity service sends
        }
        *slot = Some(decode(value)?);
    }
    let state = state?;
    if state.len() != expected_state.len() || !constant_time_eq(state.as_bytes(), expected_state.as_bytes()) {
        return None;
    }
    match (code, error) {
        (Some(code), None) if !code.is_empty() => Some(Returned { code: Some(code), error: None }),
        (None, Some(error)) if !error.is_empty() => Some(Returned { code: None, error: Some(error) }),
        _ => None,
    }
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    left.len() == right.len() && left.iter().zip(right).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

/// application/x-www-form-urlencoded value -> text (printable ASCII only, which is all a code or state contains).
fn decode(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'%' => {
                let hex = std::str::from_utf8(bytes.get(index + 1..index + 3)?).ok()?;
                out.push(u8::from_str_radix(hex, 16).ok()?);
                index += 3;
            }
            b'+' => {
                out.push(b' ');
                index += 1;
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    (out.len() <= MAX_VALUE && out.iter().all(|byte| (0x20..0x7f).contains(byte))).then(|| String::from_utf8(out).ok()).flatten()
}

fn respond(stream: &mut TcpStream, status: &str, location: Option<&str>) {
    let body = if location.is_some() { "" } else { "<!doctype html><meta charset=\"utf-8\"><title>BillieWeather</title><p>You can close this tab and return to BillieWeather.</p>" };
    let extra = location.map(|target| format!("Location: {target}\r\n")).unwrap_or_default();
    let head = format!(
        "HTTP/1.1 {status}\r\n{extra}Content-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
}

// --- commands (desktop only; phones receive the code through the app's URL scheme instead) -----------------

#[tauri::command]
pub fn google_loopback_start(state: tauri::State<'_, Loopback>) -> Result<u16, String> {
    if cfg!(desktop) {
        state.start()
    } else {
        Err("loopback_unavailable".into())
    }
}

#[tauri::command]
pub async fn google_loopback_wait(app: tauri::AppHandle, port: u16, state: String) -> Result<Returned, String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || app.state::<Loopback>().wait(port, &state, WAIT_LIMIT))
        .await
        .map_err(|_| "loopback_unavailable".to_string())?
}

#[tauri::command]
pub fn google_loopback_finish(state: tauri::State<'_, Loopback>, port: u16, location: Option<String>) {
    state.finish(port, location.as_deref());
}

#[tauri::command]
pub fn google_loopback_cancel(state: tauri::State<'_, Loopback>) {
    state.cancel();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn head(target: &str, host: &str) -> String {
        format!("GET {target} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: test\r\n\r\n")
    }

    fn browser(port: u16, target: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.write_all(head(target, &format!("127.0.0.1:{port}")).as_bytes()).unwrap();
        let mut answer = String::new();
        stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let _ = stream.read_to_string(&mut answer);
        answer
    }

    #[test]
    fn parses_only_this_flows_return() {
        let ok = parse(&head("/google/callback?state=abc-DEF_1&code=4%2F0Ab_c-d", "127.0.0.1:5000"), 5000, "abc-DEF_1");
        assert_eq!(ok, Some(Returned { code: Some("4/0Ab_c-d".into()), error: None }));
        let denied = parse(&head("/google/callback?state=abc&error=access_denied", "127.0.0.1:5000"), 5000, "abc");
        assert_eq!(denied, Some(Returned { code: None, error: Some("access_denied".into()) }));
        for (target, host, state) in [
            ("/google/callback?state=other&code=x", "127.0.0.1:5000", "abc"),        // another flow's state
            ("/google/callback?state=abc&code=x", "localhost:5000", "abc"),          // reached under another name
            ("/google/callback?state=abc&code=x", "evil.example", "abc"),            // DNS rebinding
            ("/google/callback?state=abc&code=x", "127.0.0.1:5001", "abc"),
            ("/other?state=abc&code=x", "127.0.0.1:5000", "abc"),
            ("/google/callback?state=abc", "127.0.0.1:5000", "abc"),                 // neither code nor error
            ("/google/callback?state=abc&code=x&error=y", "127.0.0.1:5000", "abc"),
            ("/google/callback?state=abc&state=abc&code=x", "127.0.0.1:5000", "abc"),
            ("/google/callback?state=abc&code=%0d%0aSet-Cookie", "127.0.0.1:5000", "abc"),
            ("/google/callback?state=abc&code=%zz", "127.0.0.1:5000", "abc"),
            ("/google/callback", "127.0.0.1:5000", "abc"),
        ] {
            assert_eq!(parse(&head(target, host), 5000, state), None, "{target} {host}");
        }
        assert_eq!(parse("POST /google/callback?state=abc&code=x HTTP/1.1\r\nHost: 127.0.0.1:5000\r\n\r\n", 5000, "abc"), None);
    }

    #[test]
    fn only_http_addresses_without_control_characters_are_redirect_targets() {
        assert!(safe_location("https://id.billieweather.com/v1/google/flows/x/page?token=abc"));
        assert!(safe_location("http://localhost:8100/v1/google/flows/x/page?token=abc"));
        for bad in ["javascript:alert(1)", "http://evil.example/", "https://a\r\nSet-Cookie: x=1", "https://a b", "billieweather://open", ""] {
            assert!(!safe_location(bad), "{bad:?}");
        }
    }

    #[test]
    fn the_code_reaches_the_waiting_app_and_the_tab_is_sent_to_the_result_page() {
        let loopback = Arc::new(Loopback::default());
        let port = loopback.start().unwrap();
        let waiting = { let loopback = loopback.clone(); std::thread::spawn(move || loopback.wait(port, "the-state", Duration::from_secs(10))) };
        // A stray request (wrong state) is refused and does not end the wait.
        assert!(browser(port, "/google/callback?state=guess&code=evil").starts_with("HTTP/1.1 404"));
        assert!(browser(port, "/favicon.ico").starts_with("HTTP/1.1 404"));
        // The real return: the browser's request stays open until the app has redeemed the code.
        let tab = std::thread::spawn(move || browser(port, "/google/callback?state=the-state&code=4%2Freal-code"));
        assert_eq!(waiting.join().unwrap(), Ok(Returned { code: Some("4/real-code".into()), error: None }));
        loopback.finish(port, Some("https://id.example.test/v1/google/flows/f/page?token=t"));
        let answer = tab.join().unwrap();
        assert!(answer.starts_with("HTTP/1.1 302 Found\r\nLocation: https://id.example.test/v1/google/flows/f/page?token=t\r\n"), "{answer}");
        assert!(!answer.contains("real-code"));
        // The port is closed afterwards.
        assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
    }

    #[test]
    fn cancel_and_timeout_end_the_wait_and_a_new_flow_replaces_the_old_listener() {
        let loopback = Arc::new(Loopback::default());
        let port = loopback.start().unwrap();
        assert_eq!(loopback.wait(port, "s", Duration::from_millis(120)), Err("timeout".into()));
        assert_eq!(loopback.wait(port, "s", Duration::from_millis(120)), Err("already_waiting".into()));
        let second = loopback.start().unwrap();
        assert_eq!(loopback.wait(port, "s", Duration::from_millis(120)), Err("not_started".into()));
        let waiting = { let loopback = loopback.clone(); std::thread::spawn(move || loopback.wait(second, "s", Duration::from_secs(10))) };
        std::thread::sleep(Duration::from_millis(100));
        loopback.cancel();
        assert_eq!(waiting.join().unwrap(), Err("cancelled".into()));
        assert_eq!(loopback.wait(second, "", Duration::from_millis(50)), Err("invalid_state".into()));
        // An unsafe target is never written into a header: the tab gets the plain page instead.
        let third = loopback.start().unwrap();
        let waiting = { let loopback = loopback.clone(); std::thread::spawn(move || loopback.wait(third, "s3", Duration::from_secs(10))) };
        let tab = std::thread::spawn(move || browser(third, "/google/callback?state=s3&error=access_denied"));
        assert_eq!(waiting.join().unwrap(), Ok(Returned { code: None, error: Some("access_denied".into()) }));
        loopback.finish(third, Some("https://x\r\nSet-Cookie: a=b"));
        let answer = tab.join().unwrap();
        assert!(answer.starts_with("HTTP/1.1 200 OK") && !answer.contains("Set-Cookie"), "{answer}");
    }

    #[test]
    fn a_program_trickling_bytes_cannot_hold_the_listener_past_the_read_deadline() {
        let loopback = Arc::new(Loopback::default());
        let port = loopback.start().unwrap();
        let started = Instant::now();
        let waiting = { let loopback = loopback.clone(); std::thread::spawn(move || loopback.wait(port, "s4", Duration::from_secs(20))) };
        let trickle = std::thread::spawn(move || {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
            for _ in 0..24 {
                if stream.write_all(b"G").is_err() { break; }
                std::thread::sleep(Duration::from_millis(500));
            }
        });
        std::thread::sleep(Duration::from_millis(200));
        let tab = std::thread::spawn(move || browser(port, "/google/callback?state=s4&code=real"));
        assert_eq!(waiting.join().unwrap(), Ok(Returned { code: Some("real".into()), error: None }));
        assert!(started.elapsed() < Duration::from_secs(8), "held for {:?}", started.elapsed());
        loopback.finish(port, None);
        tab.join().unwrap();
        trickle.join().unwrap();
    }
}
