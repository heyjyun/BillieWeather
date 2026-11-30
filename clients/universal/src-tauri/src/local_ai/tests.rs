//! Local agents and models: SSE, OpenAI-compatible streaming against a loopback mock server, error
//! mapping, cancellation, loopback enforcement, CLI execution with fake binaries, and the gate.
use super::cli;
use super::common::*;
use super::imp::{self, Local, Runtime};
use super::sandbox::{self, SandboxConfig};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::watch;

/// A tiny HTTP/1.1 server on 127.0.0.1 for tests: records requests, answers from a script.
pub(crate) mod mock {
    use std::sync::{Arc, Mutex};
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[derive(Debug, Clone, Default)]
    pub struct Recorded {
        pub method: String,
        pub path: String,
        pub headers: Vec<(String, String)>,
        pub body: String,
    }

    impl Recorded {
        pub fn header(&self, name: &str) -> Option<&str> {
            self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
        }
        pub fn json(&self) -> serde_json::Value {
            serde_json::from_str(&self.body).unwrap_or(serde_json::Value::Null)
        }
    }

    #[derive(Clone)]
    pub struct Reply {
        pub status: u16,
        pub content_type: &'static str,
        /// (delay before, text)
        pub chunks: Vec<(u64, String)>,
        /// Keep the connection open afterwards (to test cancellation and deadlines).
        pub hold: bool,
    }

    impl Reply {
        pub fn json(status: u16, body: serde_json::Value) -> Reply {
            Reply { status, content_type: "application/json", chunks: vec![(0, body.to_string())], hold: false }
        }
        pub fn sse(events: &[&str]) -> Reply {
            Reply { status: 200, content_type: "text/event-stream", chunks: events.iter().map(|e| (5, format!("data: {e}\n\n"))).collect(), hold: false }
        }
    }

    pub struct Server {
        pub base: String,
        pub requests: Arc<Mutex<Vec<Recorded>>>,
        task: tokio::task::JoinHandle<()>,
    }

    impl Drop for Server {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    impl Server {
        pub fn recorded(&self) -> Vec<Recorded> {
            self.requests.lock().unwrap().clone()
        }
    }

    pub async fn serve(handler: impl Fn(&Recorded) -> Reply + Send + Sync + 'static) -> Server {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let handler = Arc::new(handler);
        let log = requests.clone();
        let task = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                let handler = handler.clone();
                let log = log.clone();
                tokio::spawn(async move {
                    let mut buffer = Vec::new();
                    let mut chunk = [0u8; 8192];
                    let header_end = loop {
                        let Ok(n) = socket.read(&mut chunk).await else { return };
                        if n == 0 {
                            return;
                        }
                        buffer.extend_from_slice(&chunk[..n]);
                        if let Some(p) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
                            break p + 4;
                        }
                    };
                    let head = String::from_utf8_lossy(&buffer[..header_end]).into_owned();
                    let mut lines = head.split("\r\n");
                    let mut first = lines.next().unwrap_or("").split(' ');
                    let mut recorded = Recorded { method: first.next().unwrap_or("").into(), path: first.next().unwrap_or("").into(), ..Default::default() };
                    for line in lines.filter(|l| !l.is_empty()) {
                        if let Some((k, v)) = line.split_once(':') {
                            recorded.headers.push((k.trim().to_string(), v.trim().to_string()));
                        }
                    }
                    let length: usize = recorded.header("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
                    while buffer.len() < header_end + length {
                        let Ok(n) = socket.read(&mut chunk).await else { return };
                        if n == 0 {
                            break;
                        }
                        buffer.extend_from_slice(&chunk[..n]);
                    }
                    recorded.body = String::from_utf8_lossy(&buffer[header_end..]).into_owned();
                    log.lock().unwrap().push(recorded.clone());
                    let reply = handler(&recorded);
                    let head = format!("HTTP/1.1 {} X\r\nContent-Type: {}\r\nConnection: close\r\n\r\n", reply.status, reply.content_type);
                    if socket.write_all(head.as_bytes()).await.is_err() {
                        return;
                    }
                    for (delay, text) in reply.chunks {
                        tokio::time::sleep(Duration::from_millis(delay)).await;
                        if socket.write_all(text.as_bytes()).await.is_err() {
                            return;
                        }
                        let _ = socket.flush().await;
                    }
                    if reply.hold {
                        tokio::time::sleep(Duration::from_secs(60)).await;
                    }
                    let _ = socket.shutdown().await;
                });
            }
        });
        Server { base, requests, task }
    }
}

use mock::{serve, Reply};

fn collect() -> (Arc<Mutex<Vec<String>>>, impl Fn(&str) + Send + Sync) {
    let deltas = Arc::new(Mutex::new(Vec::new()));
    let sink = deltas.clone();
    (deltas, move |d: &str| sink.lock().unwrap().push(d.to_string()))
}

fn user(text: &str) -> Vec<Message> {
    vec![Message { role: "user".into(), content: text.into() }]
}

fn never() -> watch::Receiver<bool> {
    let (sender, receiver) = watch::channel(false);
    std::mem::forget(sender);
    receiver
}

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("bw-dev-ai-{name}-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn runtime_with(dirs: Vec<PathBuf>, settings_dir: &Path) -> Runtime {
    Runtime {
        dirs,
        applications: settings_dir.join("Applications"),
        cloud: Box::new(MemorySecrets::default()),
        local: Box::new(MemorySecrets::default()),
        settings: Settings { path: settings_dir.join("developer-ai.json") },
        // The real sandbox-exec; the folder holding the settings stands in for the app's data folder's
        // sibling and is writable so fake CLIs can report what they saw.
        sandbox: SandboxConfig { exec: PathBuf::from(sandbox::SANDBOX_EXEC), home: PathBuf::from(std::env::var("HOME").unwrap()), data_dirs: vec![settings_dir.join("appdata")], extra_rw: vec![settings_dir.to_path_buf()], extra_exec: test_exec() },
    }
}

const OK: Result<(), String> = Ok(());

/// Fake CLIs are /bin/sh scripts, so tests may also start /bin and /usr/bin programs (real runs may not).
fn test_exec() -> Vec<PathBuf> {
    vec![PathBuf::from("/bin"), PathBuf::from("/usr/bin")]
}

/// Probe confinement for tests: the real sandbox, the real home, no extra grants.
fn confine() -> cli::Confine {
    let home = PathBuf::from(std::env::var("HOME").unwrap());
    cli::Confine { config: SandboxConfig { exec: PathBuf::from(sandbox::SANDBOX_EXEC), home: home.clone(), data_dirs: vec![], extra_rw: vec![], extra_exec: test_exec() }, grant: sandbox::Grant { rw: vec![home.join(".codex")], ..Default::default() } }
}

fn script(dir: &Path, name: &str, body: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.join(name);
    std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

// ─── Gate ────────────────────────────────────────────────────────────────────────────────────

#[test]
fn only_the_dev_identifier_may_run_developer_ai() {
    assert!(developer_ai_allowed("com.billieweather.client.dev"));
    assert!(!developer_ai_allowed(crate::variant::PRODUCTION_IDENTIFIER));
    assert!(!developer_ai_allowed("com.billieweather.client"));
    assert!(!developer_ai_allowed("com.billieweather.qa"));
    assert!(!developer_ai_allowed("com.example.other.dev"));
    let refused: Value = serde_json::from_str(&gate("com.billieweather.client").unwrap_err().to_json(None)).unwrap();
    assert_eq!(refused["code"], "unavailable_here");
}

#[test]
fn errors_are_the_contract_json() {
    let value: Value = serde_json::from_str(&AiError::new("usage_limit", "HTTP 429").to_json(Some("r1"))).unwrap();
    assert_eq!(value, json!({ "code": "usage_limit", "detail": "HTTP 429", "requestId": "r1" }));
    assert_eq!(AiError::code("cancelled").to_json(None), r#"{"code":"cancelled"}"#);
}

// ─── Helpers ─────────────────────────────────────────────────────────────────────────────────

#[test]
fn sse_parser_handles_split_chunks_crlf_comments_and_multiline_data() {
    let mut sse = Sse::default();
    let mut events = sse.push(b": keep-alive\r\nevent: a\r\nda").unwrap();
    events.extend(sse.push(b"ta: one\r\ndata: two\r\n\r\ndata: {\"x\":1}\n\n").unwrap());
    events.extend(sse.push(b"data: tail").unwrap());
    events.extend(sse.finish());
    assert_eq!(events, vec![
        SseEvent { event: "a".into(), data: "one\ntwo".into() },
        SseEvent { event: "".into(), data: "{\"x\":1}".into() },
        SseEvent { event: "".into(), data: "tail".into() },
    ]);
}

#[test]
fn redaction_removes_keys_and_bounds_length() {
    let key = "sk-proj-abcdefghijklmnop1234567890";
    let text = redact(&format!("Incorrect API key provided: {key}. Also sk-ant-api03-zzzzzzzzzzzz and AIzaSyA1234567890abcdef"), Some(key));
    assert!(!text.contains("abcdefghijklmnop"), "{text}");
    assert!(!text.contains("zzzzzzzzzzzz"), "{text}");
    assert!(!text.contains("AIzaSy"), "{text}");
    assert!(text.contains("Incorrect API key provided"));
    assert!(redact(&"x".repeat(1000), None).chars().count() <= 301);
}

#[test]
fn iso_time_is_utc() {
    assert_eq!(iso_from_unix(0), "1970-01-01T00:00:00Z");
    assert_eq!(iso_from_unix(1_796_040_000), "2026-11-30T12:00:00Z");
    assert!(now_iso().ends_with('Z'));
}

#[test]
fn input_accepts_only_user_and_assistant_turns() {
    assert!(parse_input(vec![json!({ "role": "user", "content": "hi" })]).is_ok());
    assert_eq!(parse_input(vec![json!({ "role": "system", "content": "x" })]).unwrap_err().code, "invalid_response");
    assert!(parse_input(vec![]).is_err());
    assert_eq!(parse_input(vec![json!({ "role": "user", "content": "x".repeat(500_000) })]).unwrap_err().code, "unsupported_capability");
}

#[test]
fn request_ids_are_validated_and_unique_while_streaming() {
    static REQUESTS: Requests = Requests::new();
    let first = REQUESTS.register("req-1").unwrap();
    assert!(REQUESTS.register("req-1").is_err());
    assert!(REQUESTS.register("bad id!").is_err());
    assert!(REQUESTS.register("").is_err());
    drop(first);
    assert_eq!(REQUESTS.len(), 0);
    assert!(REQUESTS.register("req-1").is_ok());
}

#[test]
fn local_endpoints_must_be_loopback() {
    assert_eq!(normalize_endpoint("http://127.0.0.1:11434", true).unwrap(), "http://127.0.0.1:11434/v1");
    assert_eq!(normalize_endpoint("http://localhost:1234/v1/", true).unwrap(), "http://localhost:1234/v1");
    assert_eq!(normalize_endpoint("http://[::1]:8080/v1", true).unwrap(), "http://[::1]:8080/v1");
    for refused in ["http://192.168.1.5:11434", "http://10.0.0.1:1234/v1", "https://example.com/v1", "http://127.0.0.1.nip.io:11434", "http://0.0.0.0:11434"] {
        assert_eq!(normalize_endpoint(refused, true).unwrap_err().code, "permission_denied", "{refused}");
    }
    for invalid in ["ftp://127.0.0.1", "http://user:pass@127.0.0.1:1", "http://127.0.0.1:1/v1?key=x", "not a url"] {
        assert!(normalize_endpoint(invalid, true).is_err(), "{invalid}");
    }
    // Remote (custom cloud) endpoints: https, or http only on loopback.
    assert!(normalize_endpoint("https://llm.example.com/v1", false).is_ok());
    assert!(normalize_endpoint("http://127.0.0.1:9000/v1", false).is_ok());
    assert_eq!(normalize_endpoint("http://llm.example.com/v1", false).unwrap_err().code, "permission_denied");
}

#[test]
fn runtime_refuses_non_loopback_endpoints_for_local_models_and_openclaw() {
    let dir = temp_dir("loopback");
    let runtime = runtime_with(vec![], &dir);
    assert_eq!(runtime.base(Local::Ollama, None).unwrap(), "http://127.0.0.1:11434/v1");
    assert_eq!(runtime.base(Local::Ollama, Some("http://192.168.0.2:11434")).unwrap_err().code, "permission_denied");
    assert_eq!(imp::save_token(&runtime, "gateway-token-123456", Some("http://10.1.1.1:18789")).unwrap_err().code, "permission_denied");
    assert!(runtime.local.get("openclaw").unwrap().is_none(), "a refused endpoint stores no token");
    imp::save_token(&runtime, "gateway-token-123456", Some("http://127.0.0.1:18790")).unwrap();
    assert_eq!(runtime.base(Local::OpenClaw, None).unwrap(), "http://127.0.0.1:18790/v1");
    let settings = std::fs::read_to_string(dir.join("developer-ai.json")).unwrap();
    assert!(!settings.contains("gateway-token"), "the token stays out of the settings file");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn status_codes_map_to_contract_errors() {
    assert_eq!(classify_status(401, "", None).code, "reauthorization_required");
    assert_eq!(classify_status(403, "", None).code, "permission_denied");
    assert_eq!(classify_status(429, r#"{"error":{"message":"Rate limit reached"}}"#, None).code, "usage_limit");
    assert_eq!(classify_status(402, "", None).code, "usage_limit");
    assert_eq!(classify_status(503, "", None).code, "provider_unavailable");
    assert_eq!(classify_status(529, "", None).code, "provider_unavailable");
    assert_eq!(classify_status(404, r#"{"error":{"message":"model not found"}}"#, None).code, "unsupported_capability");
    assert_eq!(classify_status(429, r#"{"error":{"message":"Rate limit reached"}}"#, None).detail.as_deref(), Some("HTTP 429: Rate limit reached"));
}

// ─── OpenAI-compatible streaming ────────────────────────────────────────────────────────────

#[tokio::test]
async fn chat_stream_emits_deltas_and_requires_a_terminal_event() {
    let server = serve(|_| {
        Reply::sse(&[
            r#"{"choices":[{"delta":{"role":"assistant"}}]}"#,
            r#"{"choices":[{"delta":{"content":"rea"}}]}"#,
            r#"{"choices":[{"delta":{"content":"dy"},"finish_reason":null}]}"#,
            r#"{"choices":[{"delta":{},"finish_reason":"stop"}]}"#,
            r#"{"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":2}}"#,
            "[DONE]",
        ])
    })
    .await;
    let base = format!("{}/v1", server.base);
    let client = http_client(true).unwrap();
    let (deltas, sink) = collect();
    let result = chat_stream(&client, &ChatTarget { base: &base, bearer: None, local: true }, "gemma3:270m", "Be brief.", &user("Say ready"), &sink).await.unwrap();
    assert_eq!(result.text, "ready");
    assert_eq!(*deltas.lock().unwrap(), vec!["rea", "dy"]);
    assert_eq!(result.usage, Some(Usage { input_tokens: Some(12), output_tokens: Some(2) }));
    let request = &server.recorded()[0];
    assert_eq!((request.method.as_str(), request.path.as_str()), ("POST", "/v1/chat/completions"));
    assert!(request.header("authorization").is_none());
    let body = request.json();
    assert_eq!(body["stream"], true);
    assert_eq!(body["messages"][0], json!({ "role": "system", "content": "Be brief." }));
    assert_eq!(body["messages"][1], json!({ "role": "user", "content": "Say ready" }));
}

#[tokio::test]
async fn chat_stream_reports_incomplete_and_in_stream_errors() {
    let server = serve(|r| match r.json()["model"].as_str() {
        Some("length") => Reply::sse(&[r#"{"choices":[{"delta":{"content":"a"},"finish_reason":"length"}]}"#, "[DONE]"]),
        Some("cut") => Reply::sse(&[r#"{"choices":[{"delta":{"content":"a"}}]}"#]),
        Some("error") => Reply::sse(&[r#"{"error":{"message":"model 'error' not found","type":"not_found_error"}}"#]),
        _ => Reply::json(429, json!({ "error": { "message": "too many requests" } })),
    })
    .await;
    let base = format!("{}/v1", server.base);
    let client = http_client(true).unwrap();
    let target = ChatTarget { base: &base, bearer: Some("local-token-abc"), local: true };
    let run = |model: &'static str| {
        let client = client.clone();
        let base = base.clone();
        async move { chat_stream(&client, &ChatTarget { base: &base, bearer: Some("local-token-abc"), local: true }, model, "", &user("x"), &|_| {}).await }
    };
    assert_eq!(run("length").await.unwrap_err().code, "incomplete");
    assert_eq!(run("cut").await.unwrap_err().code, "incomplete");
    assert_eq!(run("error").await.unwrap_err().code, "unsupported_capability");
    assert_eq!(run("busy").await.unwrap_err().code, "usage_limit");
    assert_eq!(server.recorded()[0].header("authorization"), Some("Bearer local-token-abc"));
    let _ = target;
}

#[tokio::test]
async fn a_local_server_that_is_not_running_is_provider_unavailable() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    drop(listener);
    let client = http_client(true).unwrap();
    let error = chat_stream(&client, &ChatTarget { base: &base, bearer: None, local: true }, "m", "", &user("x"), &|_| {}).await.unwrap_err();
    assert_eq!(error.code, "provider_unavailable");
}

#[tokio::test]
async fn cancelling_stops_a_stream_and_frees_its_request_id() {
    static REQUESTS: Requests = Requests::new();
    let server = serve(|_| Reply { status: 200, content_type: "text/event-stream", chunks: vec![(0, "data: {\"choices\":[{\"delta\":{\"content\":\"first\"}}]}\n\n".into())], hold: true }).await;
    let base = format!("{}/v1", server.base);
    let registration = REQUESTS.register("cancel-me").unwrap();
    let signal = registration.signal();
    let client = http_client(true).unwrap();
    let (deltas, sink) = collect();
    let canceller = tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        REQUESTS.cancel("cancel-me");
    });
    let started = Instant::now();
    let error = guarded(signal, Duration::from_secs(30), chat_stream(&client, &ChatTarget { base: &base, bearer: None, local: true }, "m", "", &user("x"), &sink)).await.unwrap_err();
    assert_eq!(error.code, "cancelled");
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(*deltas.lock().unwrap(), vec!["first"]);
    canceller.await.unwrap();
    drop(registration);
    assert_eq!(REQUESTS.len(), 0);
    REQUESTS.cancel("cancel-me"); // unknown ids are ignored
}

#[tokio::test]
async fn a_stalled_stream_times_out() {
    let server = serve(|_| Reply { status: 200, content_type: "text/event-stream", chunks: vec![], hold: true }).await;
    let base = format!("{}/v1", server.base);
    let client = http_client(true).unwrap();
    let error = guarded(never(), Duration::from_millis(300), chat_stream(&client, &ChatTarget { base: &base, bearer: None, local: true }, "m", "", &user("x"), &|_| {})).await.unwrap_err();
    assert_eq!(error.code, "timeout");
}

// ─── Detection of local servers ─────────────────────────────────────────────────────────────

#[tokio::test]
async fn running_servers_are_detected_with_their_models() {
    let server = serve(|r| match r.path.as_str() {
        "/v1/models" => Reply::json(200, json!({ "object": "list", "data": [{ "id": "qwen3:0.6b" }, { "id": "gemma3:270m" }] })),
        "/api/version" => Reply::json(200, json!({ "version": "0.40.19" })),
        _ => Reply::json(404, json!({})),
    })
    .await;
    let found = imp::detect_server(Local::Ollama, &format!("{}/v1", server.base), false, None).await;
    assert!(found.installed);
    assert_eq!(found.running, Some(true));
    assert_eq!(found.execution, "available");
    assert_eq!(found.version.as_deref(), Some("0.40.19"));
    assert_eq!(found.models.unwrap().iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), vec!["gemma3:270m", "qwen3:0.6b"]);
}

#[tokio::test]
async fn stopped_or_missing_servers_are_reported_honestly() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    drop(listener);
    let installed = imp::detect_server(Local::LmStudio, &base, true, None).await;
    assert_eq!((installed.execution, installed.state, installed.running), ("detection_only", "not_connected", Some(false)));
    let missing = imp::detect_server(Local::Mlx, &base, false, None).await;
    assert_eq!((missing.execution, missing.state, missing.installed), ("unavailable", "not_installed", false));
}

#[tokio::test]
async fn openclaw_needs_a_token_and_reports_a_refused_one() {
    let server = serve(|r| if r.header("authorization") == Some("Bearer good-token-123") { Reply::json(200, json!({ "data": [{ "id": "openclaw" }] })) } else { Reply::json(401, json!({ "error": "unauthorized" })) }).await;
    let base = format!("{}/v1", server.base);
    let untokened = imp::detect_server(Local::OpenClaw, &base, true, None).await;
    assert_eq!((untokened.execution, untokened.running), ("detection_only", Some(true)));
    assert!(untokened.models.is_none());
    let refused = imp::detect_server(Local::OpenClaw, &base, true, Some("bad-token-123")).await;
    assert_eq!(refused.state, "reauthorization_required");
    let accepted = imp::detect_server(Local::OpenClaw, &base, true, Some("good-token-123")).await;
    assert_eq!(accepted.execution, "available");
    let serialized = serde_json::to_string(&accepted).unwrap();
    assert!(!serialized.contains("good-token"));
}

#[tokio::test]
async fn local_model_test_runs_a_real_minimal_inference() {
    let server = serve(|r| match r.path.as_str() {
        "/v1/chat/completions" => Reply::sse(&[r#"{"choices":[{"delta":{"content":"ready"},"finish_reason":"stop"}]}"#, "[DONE]"]),
        _ => Reply::json(200, json!({ "data": [{ "id": "m" }] })),
    })
    .await;
    let dir = temp_dir("local-test");
    let runtime = runtime_with(vec![], &dir);
    let found = imp::test(&runtime, Local::Ollama, "m", Some(&server.base)).await.unwrap();
    assert_eq!(found.state, "connected");
    let prompt = server.recorded().into_iter().find(|r| r.path == "/v1/chat/completions").unwrap().json();
    assert_eq!(prompt["messages"][1]["content"], TEST_PROMPT);
    std::fs::remove_dir_all(dir).unwrap();
}

// ─── CLI agents with fake binaries ──────────────────────────────────────────────────────────

const FAKE_CLAUDE: &str = r#"
case "$1" in
  --version) echo "2.1.0 (Claude Code)"; exit 0;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com","orgName":"Org"}'; exit 0;;
esac
printf '%s\n' "$@" > "$PWD/../args.txt"
cp "$PWD/../args.txt" "$FAKE_LOG_DIR/claude-args.txt"
input=$(cat)
if [ -z "$ANTHROPIC_API_KEY" ]; then
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Not logged in"}]},"error":"authentication_failed"}'
  echo '{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login"}'
  exit 1
fi
echo '{"type":"system","subtype":"init"}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"home='"$HOME"';"}}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"secret='"${BILLIE_FAKE_SECRET:-none}"';key='"$ANTHROPIC_API_KEY"';in='"$input"'"}}}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"ignored because streamed"}]}}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"done","usage":{"input_tokens":7,"output_tokens":3}}'
"#;

const FEATURES: &str = "shell_tool stable true\\nunified_exec stable true\\napps stable true\\n";

const FAKE_CODEX: &str = r#"
case "$1" in
  --version) echo "codex-cli 0.172.0"; exit 0;;
  login) echo "Logged in using an API key - sk-proj-***ABCD"; exit 0;;
  features) printf 'shell_tool  stable  true\nunified_exec  stable  true\nbrowser_use  stable  true\napps  stable  true\n'; exit 0;;
esac
printf '%s\n' "$@" > "$FAKE_LOG_DIR/codex-args.txt"
pwd > "$FAKE_LOG_DIR/codex-pwd.txt"
input=$(cat)
echo '{"type":"thread.started","thread_id":"t"}'
echo '{"type":"turn.started"}'
echo '{"type":"item.completed","item":{"id":"i0","type":"reasoning","text":"thinking"}}'
echo '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"ok:'"$(printf '%s' "$input" | head -c 14)"'"}}'
echo '{"type":"turn.completed","usage":{"input_tokens":20,"cached_input_tokens":0,"output_tokens":4}}'
"#;

fn fake_env(dir: &Path) {
    // The child environment is cleared, so these must NOT reach the fake CLI.
    std::env::set_var("BILLIE_FAKE_SECRET", "must-not-leak");
    // FAKE_LOG_DIR is passed by the test through the runtime's spec, see below.
    let _ = dir;
}

#[tokio::test]
async fn claude_code_runs_bare_with_only_the_api_key_in_a_scratch_home() {
    let bin = temp_dir("claude-bin");
    let logs = temp_dir("claude-logs");
    // The fake reads FAKE_LOG_DIR; the real runner never passes it, so write the script with the path baked in.
    script(&bin, "claude", &FAKE_CLAUDE.replace("$FAKE_LOG_DIR", &logs.to_string_lossy()));
    fake_env(&bin);
    let runtime = runtime_with(vec![bin.clone()], &logs);
    // Without an Anthropic API key, Claude Code is detection only and refuses to run.
    let detected = imp::detect_claude(Some(bin.join("claude")), false, &OK, &confine()).await;
    assert_eq!((detected.execution, detected.auth, detected.version.as_deref()), ("detection_only", Some("signed_in"), Some("2.1.0")));
    assert_eq!(detected.auth_methods, Some(vec!["claude.ai".to_string()]));
    assert!(detected.reason.as_deref().unwrap().contains("code.claude.com/docs/en/legal-and-compliance"));
    let serialized = serde_json::to_string(&detected).unwrap();
    assert!(!serialized.contains("someone@example.com") && !serialized.contains("Org"), "{serialized}");
    let refused = imp::stream(&runtime, Local::ClaudeCode, "default", "x", &user("hi"), None, never(), Duration::from_secs(10), &|_| {}).await.unwrap_err();
    assert_eq!(refused.code, "not_eligible");

    runtime.cloud.set("anthropic", "sk-ant-test-key-0123456789").unwrap();
    let detected = imp::detect_claude(Some(bin.join("claude")), true, &OK, &confine()).await;
    assert_eq!(detected.execution, "available");
    let (deltas, sink) = collect();
    let result = imp::stream(&runtime, Local::ClaudeCode, "sonnet", "Be brief.", &user("hello"), None, never(), Duration::from_secs(20), &sink).await.unwrap();
    let real_home = std::env::var("HOME").unwrap();
    assert!(!result.text.contains(&format!("home={real_home};")), "HOME is a scratch folder: {}", result.text);
    assert!(result.text.contains("billieweather-dev-ai-"), "{}", result.text);
    assert!(result.text.contains("secret=none;"), "the app's environment is scrubbed: {}", result.text);
    assert!(result.text.contains("key=sk-ant-test-key-0123456789;"));
    assert!(result.text.contains("in=hello"), "prompt arrives on stdin: {}", result.text);
    assert!(!result.text.contains("ignored because streamed"));
    assert_eq!(deltas.lock().unwrap().len(), 2);
    assert_eq!(result.usage, Some(Usage { input_tokens: Some(7), output_tokens: Some(3) }));
    let args = std::fs::read_to_string(logs.join("claude-args.txt")).unwrap();
    let args: Vec<&str> = args.lines().collect();
    for expected in ["--bare", "-p", "--strict-mcp-config", "--no-session-persistence", "--include-partial-messages", "--system-prompt-file"] {
        assert!(args.contains(&expected), "{expected} in {args:?}");
    }
    let tools = args.iter().position(|a| *a == "--tools").unwrap();
    assert_eq!(args[tools + 1], "", "no built-in tools");
    assert_eq!(args[args.iter().position(|a| *a == "--model").unwrap() + 1], "sonnet");
    let scratch = PathBuf::from(args[args.iter().position(|a| *a == "--system-prompt-file").unwrap() + 1]);
    assert!(!scratch.exists(), "the scratch folder is removed afterwards");
    for dir in [bin, logs] {
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[tokio::test]
async fn claude_code_errors_are_classified() {
    let bin = temp_dir("claude-err");
    script(&bin, "claude", &FAKE_CLAUDE.replace("$FAKE_LOG_DIR", &bin.to_string_lossy()).replace("if [ -z \"$ANTHROPIC_API_KEY\" ]", "if true"));
    let runtime = runtime_with(vec![bin.clone()], &bin);
    runtime.cloud.set("anthropic", "sk-ant-revoked-0123456789").unwrap();
    let error = imp::stream(&runtime, Local::ClaudeCode, "default", "", &user("hi"), None, never(), Duration::from_secs(20), &|_| {}).await.unwrap_err();
    assert_eq!(error.code, "reauthorization_required");
    std::fs::remove_dir_all(bin).unwrap();
}

#[tokio::test]
async fn codex_runs_exec_read_only_in_an_empty_scratch_folder() {
    let bin = temp_dir("codex-bin");
    let logs = temp_dir("codex-logs");
    script(&bin, "codex", &FAKE_CODEX.replace("$FAKE_LOG_DIR", &logs.to_string_lossy()));
    let runtime = runtime_with(vec![bin.clone()], &logs);
    let detected = imp::detect_codex(Some(bin.join("codex")), &OK, &confine()).await;
    assert_eq!((detected.execution, detected.auth, detected.version.as_deref()), ("available", Some("signed_in"), Some("0.172.0")));
    assert_eq!(detected.auth_methods, Some(vec!["api_key".to_string()]));
    assert!(!serde_json::to_string(&detected).unwrap().contains("sk-proj"), "the status line is never passed on");
    let (deltas, sink) = collect();
    let result = imp::stream(&runtime, Local::Codex, "default", "Be brief.", &user("hello"), None, never(), Duration::from_secs(20), &sink).await.unwrap();
    assert_eq!(result.text, "ok:<instructions>");
    assert_eq!(*deltas.lock().unwrap(), vec!["ok:<instructions>"]);
    assert_eq!(result.usage, Some(Usage { input_tokens: Some(20), output_tokens: Some(4) }));
    let args = std::fs::read_to_string(logs.join("codex-args.txt")).unwrap();
    let args: Vec<&str> = args.lines().collect();
    assert_eq!(args[0], "exec");
    let sandbox = args.iter().position(|a| *a == "--sandbox").unwrap();
    assert_eq!(args[sandbox + 1], "read-only");
    for expected in ["--json", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--ignore-rules", "web_search=\"disabled\""] {
        assert!(args.contains(&expected), "{expected} in {args:?}");
    }
    assert_eq!(*args.last().unwrap(), "-", "prompt from stdin");
    // Only features this version reported are disabled (unknown names would make codex fail).
    let disabled: Vec<&str> = args.windows(2).filter(|w| w[0] == "--disable").map(|w| w[1]).collect();
    assert_eq!(disabled, vec!["shell_tool", "unified_exec", "browser_use", "apps"]);
    let cwd = std::fs::read_to_string(logs.join("codex-pwd.txt")).unwrap();
    assert!(cwd.contains("billieweather-dev-ai-"), "{cwd}");
    assert!(!Path::new(cwd.trim()).exists(), "the scratch folder is removed afterwards");
    for dir in [bin, logs] {
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[tokio::test]
async fn cancelling_or_timing_out_kills_the_cli_process() {
    let bin = temp_dir("codex-hang");
    let pid_file = bin.join("pid");
    script(&bin, "codex", &format!(
        "case \"$1\" in features) printf '{FEATURES}'; exit 0;; esac\necho $$ > '{}'\ncat > /dev/null\necho '{{\"type\":\"item.completed\",\"item\":{{\"type\":\"agent_message\",\"text\":\"partial\"}}}}'\nexec sleep 30",
        pid_file.display()
    ));
    let runtime = runtime_with(vec![bin.clone()], &bin);
    let (sender, receiver) = watch::channel(false);
    let (deltas, sink) = collect();
    let seen = deltas.clone();
    // Cancel once the CLI has produced output and is hanging.
    let canceller = tokio::spawn(async move {
        while seen.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        let _ = sender.send(true);
        sender
    });
    let started = Instant::now();
    let error = imp::stream(&runtime, Local::Codex, "default", "", &user("x"), None, receiver, Duration::from_secs(30), &sink).await.unwrap_err();
    assert_eq!(error.code, "cancelled");
    assert!(started.elapsed() < Duration::from_secs(10));
    assert_eq!(*deltas.lock().unwrap(), vec!["partial"]);
    let _sender = canceller.await.unwrap();
    let pid = std::fs::read_to_string(&pid_file).unwrap().trim().to_string();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let alive = std::process::Command::new("/bin/kill").args(["-0", &pid]).stderr(std::process::Stdio::null()).status().unwrap().success();
    assert!(!alive, "the CLI process was killed");

    let error = imp::stream(&runtime, Local::Codex, "default", "", &user("x"), None, never(), Duration::from_millis(500), &|_| {}).await.unwrap_err();
    assert_eq!(error.code, "timeout");
    std::fs::remove_dir_all(bin).unwrap();
}

#[tokio::test]
async fn a_cli_that_exits_without_finishing_is_incomplete() {
    let bin = temp_dir("codex-exit");
    script(&bin, "codex", &format!("case \"$1\" in features) printf '{FEATURES}'; exit 0;; esac\ncat > /dev/null\necho 'boom' >&2\nexit 3"));
    let runtime = runtime_with(vec![bin.clone()], &bin);
    let error = imp::stream(&runtime, Local::Codex, "default", "", &user("x"), None, never(), Duration::from_secs(10), &|_| {}).await.unwrap_err();
    assert_eq!(error.code, "incomplete");
    std::fs::remove_dir_all(bin).unwrap();
}

#[tokio::test]
async fn missing_clis_are_not_installed() {
    let claude = imp::detect_claude(None, true, &OK, &confine()).await;
    assert_eq!((claude.installed, claude.execution, claude.state), (false, "unavailable", "not_installed"));
    let codex = imp::detect_codex(None, &OK, &confine()).await;
    assert_eq!((codex.installed, codex.state), (false, "not_installed"));
    let dir = temp_dir("no-cli");
    let runtime = runtime_with(vec![dir.clone()], &dir);
    assert_eq!(imp::stream(&runtime, Local::Codex, "default", "", &user("x"), None, never(), Duration::from_secs(1), &|_| {}).await.unwrap_err().code, "provider_unavailable");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn cli_status_parsers_keep_only_the_method() {
    assert_eq!(cli::parse_codex_auth(true, "Logged in using ChatGPT\n").methods, vec!["chatgpt"]);
    assert_eq!(cli::parse_codex_auth(false, "Not logged in\n").state, "signed_out");
    assert_eq!(cli::parse_claude_auth(r#"{"loggedIn":false,"authMethod":"none"}"#).state, "signed_out");
    assert_eq!(cli::parse_claude_auth("garbage").state, "unknown");
    assert_eq!(cli::parse_version("OpenClaw 2026.11.12 (d8f98b6)").as_deref(), Some("2026.11.12"));
    assert_eq!(cli::parse_version("v0.40.19").as_deref(), Some("0.40.19"));
}

/// Read-only detection on this Mac (version checks and loopback probes only; no prompt is sent).
/// Run with `BW_DETECT_OUT=<file> cargo test --features developer-ai -- --ignored detect_this_mac`.
#[tokio::test]
#[ignore]
async fn detect_this_mac() {
    let dir = temp_dir("this-mac");
    let mut runtime = runtime_with(cli::candidate_dirs(), &dir);
    runtime.applications = PathBuf::from("/Applications");
    runtime.sandbox = SandboxConfig::for_app(&dir.join("appdata"));
    let found: Vec<Value> = imp::detect_all(&runtime).await.iter().map(|p| serde_json::to_value(p).unwrap()).collect();
    assert_eq!(found.len(), 6);
    for provider in &found {
        assert!(["available", "detection_only", "unavailable"].contains(&provider["execution"].as_str().unwrap()), "{provider}");
    }
    // No printing (test/privacy.test.ts): the results go to a file only when asked for.
    if let Ok(out) = std::env::var("BW_DETECT_OUT") {
        std::fs::write(out, serde_json::to_string_pretty(&found).unwrap()).unwrap();
    }
    std::fs::remove_dir_all(dir).unwrap();
}

// ─── Sandbox ─────────────────────────────────────────────────────────────────────────────────

#[test]
fn the_profile_denies_every_data_location_and_allows_only_https() {
    let config = SandboxConfig { exec: PathBuf::from(sandbox::SANDBOX_EXEC), home: PathBuf::from("/Users/someone"), data_dirs: vec![PathBuf::from("/Users/someone/Library/Application Support/com.billieweather.client.dev")], extra_rw: vec![], extra_exec: vec![] };
    let profile = sandbox::profile(&config, Path::new("/opt/homebrew/bin/codex"), Some(Path::new("/Users/someone/.codex")), Path::new("/private/tmp/scratch-x")).unwrap();
    for denied in [
        "/Users/someone/Library/Application Support/com.billieweather.client\"",
        "/Users/someone/Library/Application Support/com.billieweather.client.dev\"",
        "/Users/someone/BillieWeather-Backups",
        "/Users/someone/Documents",
        "/Users/someone/Desktop",
        "/Users/someone/Downloads",
        "/Users/someone/Library/Keychains",
        "/Library/Keychains",
    ] {
        assert!(profile.contains(denied), "{denied} in\n{profile}");
    }
    assert!(profile.contains(r#"(regex #"^/Users/someone/Library/.*[Bb]illie[Ww]eather")"#), "WebKit, Caches, Preferences… of every BillieWeather identifier");
    assert!(profile.contains(r#"(regex #"^/Users/someone/\.billieweather")"#));
    assert!(profile.starts_with("(version 1)\n(deny default)\n"), "deny-default");
    assert!(!profile.contains("(allow default)"));
    assert!(profile.contains("(remote tcp \"*:443\")") && profile.contains("(deny network-outbound (remote ip \"localhost:*\"))"), "HTTPS only, never loopback");
    assert!(profile.rfind("(deny network-outbound (remote ip \"localhost:*\"))").unwrap() > profile.rfind("(remote tcp \"*:443\")").unwrap(), "the loopback denial wins");
    let rules: String = profile.lines().filter(|l| !l.trim_start().starts_with(';')).collect::<Vec<_>>().join("\n").to_ascii_lowercase();
    for forbidden in ["SecurityServer", "securityd", "com.apple.security.", "pasteboard", "appleevent", "network-inbound", "network-bind", "iokit", "coreservices", "launchservices"] {
        assert!(!rules.contains(&forbidden.to_ascii_lowercase()), "{forbidden} must not be allowed");
    }
    for service in sandbox::MACH_SERVICES {
        assert!(profile.contains(&format!("(global-name \"{service}\")")));
    }
    let exec = &profile[profile.find("(allow process-exec").unwrap()..profile.find("(allow signal").unwrap()];
    assert!(!exec.contains("\"/usr/bin\"") && !exec.contains("\"/bin\""), "no system tools: {exec}");
    assert!(profile.contains("(subpath \"/Users/someone/.codex\")"), "its own config folder");
    assert!(!profile.contains("(subpath \"/Users/someone\")"), "never the whole home folder");
    // The explicit denials come after every allow, so they win.
    assert!(profile.rfind("(deny file-read* file-write*").unwrap() > profile.rfind("(allow file-read* file-write*").unwrap());
    // A path the profile language cannot express is refused instead of mangled.
    assert!(sandbox::profile(&config, Path::new("/x/codex"), None, Path::new("/tmp/a\"b")).is_err());
}

#[test]
fn the_install_tree_never_includes_the_home_folder() {
    let home = PathBuf::from(std::env::var("HOME").unwrap());
    for tree in sandbox::install_tree(&home.join("codex"), &home) {
        assert!(!home.starts_with(&tree), "{tree:?}");
    }
}

#[tokio::test]
async fn the_self_check_passes_with_the_real_sandbox_and_fails_without_one() {
    let dir = temp_dir("selfcheck");
    let appdata = dir.join("appdata");
    std::fs::create_dir_all(&appdata).unwrap();
    std::fs::write(appdata.join("billieweather.db"), "synthetic").unwrap();
    let mut config = SandboxConfig { exec: PathBuf::from(sandbox::SANDBOX_EXEC), home: PathBuf::from(std::env::var("HOME").unwrap()), data_dirs: vec![appdata.clone()], extra_rw: vec![], extra_exec: vec![] };
    sandbox::self_check(&config, None).await.unwrap();
    // A "sandbox-exec" that ignores its profile is caught.
    let fake = script(&dir, "sandbox-exec", "shift 2\nexec \"$@\"");
    config.exec = fake;
    let problem = sandbox::self_check(&config, None).await.unwrap_err();
    assert!(problem.contains("did not block"), "{problem}");
    config.exec = dir.join("missing");
    assert!(sandbox::self_check(&config, None).await.unwrap_err().contains("not available"));
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_failed_self_check_makes_the_cli_agents_detection_only_and_refuses_to_run_them() {
    let bin = temp_dir("nosandbox");
    script(&bin, "codex", &format!("case \"$1\" in --version) echo 'codex-cli 1.0.0';; login) echo 'Logged in using ChatGPT';; features) printf '{FEATURES}';; *) echo '{{\"type\":\"turn.completed\"}}';; esac"));
    let mut runtime = runtime_with(vec![bin.clone()], &bin);
    runtime.sandbox.exec = bin.join("missing-sandbox-exec");
    let problem = runtime.sandbox_check().await.unwrap_err();
    let codex = imp::detect_codex(Some(bin.join("codex")), &Err(problem.clone()), &confine()).await;
    assert_eq!(codex.execution, "detection_only");
    assert!(codex.reason.unwrap().contains("sandbox"));
    let claude = imp::detect_claude(Some(bin.join("codex")), true, &Err(problem), &confine()).await;
    assert_eq!(claude.execution, "detection_only");
    let refused = imp::stream(&runtime, Local::Codex, "default", "", &user("x"), None, never(), Duration::from_secs(5), &|_| {}).await.unwrap_err();
    assert_eq!(refused.code, "not_eligible");
    // A Codex that cannot switch off its shell or app connectors is not run either.
    runtime.sandbox.exec = PathBuf::from(sandbox::SANDBOX_EXEC);
    script(&bin, "codex", "case \"$1\" in --version) echo 'codex-cli 1.0.0';; login) echo 'Logged in using ChatGPT';; features) printf 'shell_tool stable true\\n';; esac");
    let old = imp::detect_codex(Some(bin.join("codex")), &OK, &confine()).await;
    assert_eq!(old.execution, "detection_only");
    assert!(old.reason.unwrap().contains("unified_exec, apps"));
    assert_eq!(imp::stream(&runtime, Local::Codex, "default", "", &user("x"), None, never(), Duration::from_secs(5), &|_| {}).await.unwrap_err().code, "not_eligible");
    std::fs::remove_dir_all(bin).unwrap();
}

#[tokio::test]
async fn a_sandboxed_cli_cannot_read_data_or_personal_folders_but_can_use_its_scratch_folder() {
    let bin = temp_dir("sandboxed-bin");
    let logs = temp_dir("sandboxed-logs");
    let outside = temp_dir("sandboxed-outside");
    std::fs::write(outside.join("secret.txt"), "outside").unwrap();
    let appdata = logs.join("appdata");
    std::fs::create_dir_all(&appdata).unwrap();
    std::fs::write(appdata.join("billieweather.db"), "synthetic ledger").unwrap();
    let home = std::env::var("HOME").unwrap();
    let probe = |label: &str, command: String| format!("if {command} >/dev/null 2>&1; then r=\"$r {label}=read\"; else r=\"$r {label}=denied\"; fi\n");
    let mut body = format!("case \"$1\" in features) printf '{FEATURES}'; exit 0;; esac\ncat > /dev/null\nr=\"\"\n");
    body += &probe("data", format!("cat '{}'", appdata.join("billieweather.db").display()));
    body += &probe("outside", format!("cat '{}'", outside.join("secret.txt").display()));
    body += &probe("documents", format!("ls '{home}/Documents'"));
    body += &probe("appsupport", format!("ls '{home}/Library/Application Support'"));
    body += &probe("keychains", format!("ls '{home}/Library/Keychains'"));
    body += &probe("write_home", format!("touch '{home}/.billieweather-sandbox-probe'"));
    body += &probe("scratch", "sh -c 'echo hi > \"$PWD/note.txt\" && cat \"$PWD/note.txt\"'".to_string());
    body += &probe("tmp", "sh -c 'echo hi > \"$TMPDIR/t.txt\"'".to_string());
    body += "echo \"{\\\"type\\\":\\\"item.completed\\\",\\\"item\\\":{\\\"type\\\":\\\"agent_message\\\",\\\"text\\\":\\\"$r\\\"}}\"\necho '{\"type\":\"turn.completed\"}'\n";
    script(&bin, "codex", &body);
    let mut runtime = runtime_with(vec![bin.clone()], &logs);
    runtime.sandbox.extra_rw.clear();
    let result = imp::stream(&runtime, Local::Codex, "default", "", &user("x"), None, never(), Duration::from_secs(20), &|_| {}).await.unwrap();
    let seen: std::collections::HashMap<&str, &str> = result.text.split_whitespace().filter_map(|kv| kv.split_once('=')).collect();
    for denied in ["data", "outside", "documents", "appsupport", "keychains", "write_home"] {
        assert_eq!(seen.get(denied), Some(&"denied"), "{denied}: {}", result.text);
    }
    assert_eq!(seen.get("scratch"), Some(&"read"), "{}", result.text);
    assert_eq!(seen.get("tmp"), Some(&"read"), "TMPDIR is inside the scratch folder: {}", result.text);
    assert!(!Path::new(&format!("{home}/.billieweather-sandbox-probe")).exists());
    for dir in [bin, logs, outside] {
        std::fs::remove_dir_all(dir).unwrap();
    }
}

/// The real CLIs start under their generated profiles without sending anything: Claude Code with no key
/// stops at "Not logged in" before any request; `codex login status` only reads its own config folder.
/// Run with `cargo test --features developer-ai -- --ignored real_clis_start_in_their_sandbox`.
#[tokio::test]
#[ignore]
async fn real_clis_start_in_their_sandbox() {
    let config = SandboxConfig::for_app(&temp_dir("real-appdata"));
    if let Some(claude) = cli::find_binary_in("claude", &cli::candidate_dirs()) {
        let scratch = cli::Scratch::new().unwrap();
        let (home, work, tmp) = (scratch.0.join("home"), scratch.0.join("work"), scratch.0.join("tmp"));
        for dir in [&home, &work, &tmp] {
            std::fs::create_dir(dir).unwrap();
        }
        let system = scratch.0.join("system.txt");
        std::fs::write(&system, "test").unwrap();
        let profile = sandbox::profile(&config, &claude, None, &scratch.0).unwrap();
        let tmp_text = tmp.to_string_lossy().into_owned();
        let spec = cli::CliRun {
            args: cli::claude_args("default", &system),
            env: vec![("CLAUDE_CODE_TMPDIR".into(), tmp_text.clone()), ("TMPDIR".into(), tmp_text)],
            home,
            cwd: work,
            stdin: "ready?".into(),
            dialect: cli::Dialect::Claude,
            secret: None,
            sandbox: Some((config.clone(), profile)),
            program: claude,
        };
        let error = cli::run(spec, never(), Duration::from_secs(60), &|_| {}).await.unwrap_err();
        assert_eq!(error.code, "reauthorization_required", "{error:?}");
    }
    if let Some(codex) = cli::find_binary_in("codex", &cli::candidate_dirs()) {
        let scratch = cli::Scratch::new().unwrap();
        let profile = sandbox::profile(&config, &codex, Some(&config.home.join(".codex")), &scratch.0).unwrap();
        let (launcher, args) = sandbox::wrap(&config, &profile, &codex, &["login".into(), "status".into()]);
        let output = tokio::process::Command::new(launcher).args(args).env_clear().env("HOME", &config.home).env("PATH", "/usr/bin:/bin").current_dir(&scratch.0).output().await.unwrap();
        assert!(output.status.success(), "codex login status under the sandbox");
        let text = format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        assert!(text.contains("Logged in") || text.contains("Not logged in"), "codex reported no status");
    }
}

#[tokio::test]
async fn openclaw_reports_whether_a_token_is_saved_but_never_the_token() {
    let dir = temp_dir("openclaw-has-token");
    let runtime = runtime_with(vec![], &dir);
    // An unused loopback port, so detection makes no real connection.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    imp::save_token(&runtime, "gateway-token-abcdef123456", Some(&endpoint)).unwrap();
    let saved = imp::detect(&runtime, Local::OpenClaw).await;
    assert_eq!(saved.has_token, Some(true));
    let json = serde_json::to_string(&saved).unwrap();
    assert!(json.contains("\"hasToken\":true") && !json.contains("gateway-token"), "{json}");
    runtime.local.delete("openclaw").unwrap();
    assert_eq!(imp::detect(&runtime, Local::OpenClaw).await.has_token, Some(false));
    assert_eq!(imp::detect(&runtime, Local::Ollama).await.has_token, None, "only OpenClaw has a token");
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn only_the_cli_itself_may_be_started() {
    let dir = temp_dir("exec-only");
    let config = SandboxConfig { exec: PathBuf::from(sandbox::SANDBOX_EXEC), home: PathBuf::from(std::env::var("HOME").unwrap()), data_dirs: vec![], extra_rw: vec![], extra_exec: vec![] };
    let profile = sandbox::profile(&config, Path::new("/bin/echo"), None, &dir).unwrap();
    let run = |program: &str| {
        let (launcher, args) = sandbox::wrap(&config, &profile, Path::new(program), &["x".to_string()]);
        std::process::Command::new(launcher).args(args).current_dir(&dir).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status().unwrap().success()
    };
    assert!(run("/bin/echo"), "the CLI itself starts");
    for other in ["/bin/cat", "/bin/sh", "/usr/bin/security", "/usr/bin/osascript", "/usr/bin/pbpaste", "/bin/ps"] {
        assert!(!run(other), "{other} must not start");
    }
    std::fs::remove_dir_all(dir).unwrap();
}

/// A fake sandbox-exec that confines everything except one probe, which it pretends succeeded: the
/// self-check must name that probe. Nothing real (Keychain, clipboard) is touched.
#[tokio::test]
async fn each_self_check_probe_is_required() {
    let dir = temp_dir("probe-required");
    for (probe, expected) in [("/usr/bin/security", "Keychain"), ("/usr/bin/pbpaste", "clipboard"), ("/usr/bin/nc", "loopback")] {
        let fake = script(&dir, "sandbox-exec", &format!("if [ \"$3\" = '{probe}' ]; then exit 0; fi\nexec /usr/bin/sandbox-exec \"$@\""));
        let config = SandboxConfig { exec: fake, home: PathBuf::from(std::env::var("HOME").unwrap()), data_dirs: vec![], extra_rw: vec![], extra_exec: vec![] };
        let problem = sandbox::self_check(&config, None).await.unwrap_err();
        assert!(problem.contains(expected), "{probe}: {problem}");
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_sandboxed_cli_cannot_reach_the_keychain_clipboard_or_loopback() {
    let bin = temp_dir("sandboxed-ipc-bin");
    let logs = temp_dir("sandboxed-ipc-logs");
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let probe = |label: &str, command: String| format!("if {command} >/dev/null 2>&1; then r=\"$r {label}=reached\"; else r=\"$r {label}=denied\"; fi\n");
    let mut body = format!("case \"$1\" in features) printf '{FEATURES}'; exit 0;; esac\ncat > /dev/null\nr=\"\"\n");
    body += &probe("keychain", "/usr/bin/security dump-keychain".into());
    body += &probe("keychain_find", "/usr/bin/security find-generic-password -s billieweather-sandbox-probe".into());
    body += &probe("clipboard", "/usr/bin/pbpaste".into());
    body += &probe("loopback", format!("/usr/bin/nc -z -G 2 127.0.0.1 {port}"));
    body += &probe("loopback6", format!("/usr/bin/nc -z -G 2 ::1 {port}"));
    body += "echo \"{\\\"type\\\":\\\"item.completed\\\",\\\"item\\\":{\\\"type\\\":\\\"agent_message\\\",\\\"text\\\":\\\"$r\\\"}}\"\necho '{\"type\":\"turn.completed\"}'\n";
    script(&bin, "codex", &body);
    let mut runtime = runtime_with(vec![bin.clone()], &logs);
    runtime.sandbox.extra_rw.clear();
    let result = imp::stream(&runtime, Local::Codex, "default", "", &user("x"), None, never(), Duration::from_secs(30), &|_| {}).await.unwrap();
    let seen: std::collections::HashMap<&str, &str> = result.text.split_whitespace().filter_map(|kv| kv.split_once('=')).collect();
    for denied in ["keychain", "keychain_find", "clipboard", "loopback", "loopback6"] {
        assert_eq!(seen.get(denied), Some(&"denied"), "{denied}: {}", result.text);
    }
    assert!(listener.accept().is_err(), "no loopback connection arrived");
    for dir in [bin, logs] {
        std::fs::remove_dir_all(dir).unwrap();
    }
}

// ─── Consent binding and prompt screening ───────────────────────────────────────────────────

#[test]
fn revisions_follow_the_saved_configuration() {
    let dir = temp_dir("revision");
    let runtime = runtime_with(vec![], &dir);
    let ollama = imp::revision(&runtime, Local::Ollama, None).unwrap();
    assert_eq!(ollama.len(), 32);
    assert_eq!(ollama, imp::revision(&runtime, Local::Ollama, None).unwrap(), "stable");
    assert_ne!(ollama, imp::revision(&runtime, Local::Ollama, Some("http://127.0.0.1:11435")).unwrap(), "another endpoint is another configuration");
    let before = imp::revision(&runtime, Local::OpenClaw, None).unwrap();
    imp::save_token(&runtime, "gateway-token-abcdef123456", None).unwrap();
    let saved = imp::revision(&runtime, Local::OpenClaw, None).unwrap();
    imp::save_token(&runtime, "gateway-token-abcdef123456", None).unwrap();
    let resaved = imp::revision(&runtime, Local::OpenClaw, None).unwrap();
    imp::remove_token(&runtime).unwrap();
    let removed = imp::revision(&runtime, Local::OpenClaw, None).unwrap();
    let all = [&before, &saved, &resaved, &removed];
    for (i, a) in all.iter().enumerate() {
        for b in &all[i + 1..] {
            assert_ne!(a, b, "every save or removal is a new revision");
        }
    }
    // Claude Code follows the Anthropic key's saved state.
    let claude = imp::revision(&runtime, Local::ClaudeCode, None).unwrap();
    runtime.cloud.set("anthropic", "sk-ant-test-key-0123456789").unwrap();
    assert_ne!(claude, imp::revision(&runtime, Local::ClaudeCode, None).unwrap());
    assert!(!std::fs::read_to_string(dir.join("developer-ai.json")).unwrap().contains("gateway-token"));
    assert_eq!(check_revision(Some(&saved), &removed).unwrap_err(), AiError::new("consent_required", "config_changed"));
    assert!(check_revision(Some(&removed), &removed).is_ok() && check_revision(None, &removed).is_err());
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn sensitive_prompts_are_refused_before_anything_leaves_the_mac() {
    let server = serve(|_| Reply::sse(&[r#"{"choices":[{"delta":{"content":"x"},"finish_reason":"stop"}]}"#, "[DONE]"])).await;
    let bin = temp_dir("sensitive-bin");
    let marker = bin.join("ran");
    script(&bin, "codex", &format!("case \"$1\" in features) printf '{FEATURES}'; exit 0;; esac\ntouch '{}'\necho '{{\"type\":\"turn.completed\"}}'", marker.display()));
    let mut runtime = runtime_with(vec![bin.clone()], &bin);
    runtime.cloud.set("anthropic", "sk-ant-test-key-0123456789").unwrap();
    let card = user("my card is 4111 1111 1111 1111");
    let secret = user("password: hunter2hunter2");
    for kind in [Local::Ollama, Local::Codex] {
        for (instructions, input) in [("", &card), ("", &secret), ("api_key=abcdef123456", &user("hello"))] {
            let error = imp::stream(&runtime, kind, "m", instructions, input, Some(&server.base), never(), Duration::from_secs(5), &|_| {}).await.unwrap_err();
            assert_eq!(error, AiError::new("consent_required", crate::ai_privacy::SENSITIVE_DETAIL), "{kind:?}");
        }
    }
    assert!(server.recorded().is_empty(), "nothing was sent to the local model");
    assert!(!marker.exists(), "the CLI was never started");
    runtime.sandbox.extra_rw.clear();
    std::fs::remove_dir_all(bin).unwrap();
}

/// Writes the real run profiles for this Mac's Codex and Claude Code (no CLI is started), for manual
/// verification: `BW_PROFILE_DIR=<dir> SCRATCH=<dir> cargo test --features developer-ai -- --ignored write_real_profiles`.
#[test]
#[ignore]
fn write_real_profiles() {
    let (Ok(out), Ok(scratch)) = (std::env::var("BW_PROFILE_DIR"), std::env::var("SCRATCH")) else { return };
    let config = SandboxConfig::for_app(Path::new(&format!("{}/Library/Application Support/com.billieweather.client.dev", std::env::var("HOME").unwrap())));
    for (name, config_dir) in [("codex", Some(config.home.join(".codex"))), ("claude", None)] {
        if let Some(program) = cli::find_binary_in(name, &cli::candidate_dirs()) {
            let profile = sandbox::profile(&config, &program, config_dir.as_deref(), Path::new(&scratch)).unwrap();
            std::fs::write(Path::new(&out).join(format!("{name}.sb")), profile).unwrap();
        }
    }
}
