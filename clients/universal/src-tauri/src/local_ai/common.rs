//! Shared plumbing for developer AI (local agents, local models, cloud APIs): the runtime gate, error
//! JSON, request cancellation, SSE parsing, OpenAI-compatible chat streaming, endpoint rules, the
//! Keychain store and the non-secret settings file. Compiled only with `developer-ai` on macOS.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::watch;

/// Upper bound for one detection probe (HTTP or `--version`).
pub const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);
/// Upper bound for one streamed answer when the WebView gives none of its own.
pub const STREAM_TIMEOUT: Duration = Duration::from_secs(180);
/// A connection test is one tiny answer, but a local model may first have to load.
pub const TEST_TIMEOUT: Duration = Duration::from_secs(90);
const MAX_INPUT_CHARS: usize = 400_000;
const MAX_SSE_BUFFER: usize = 4 * 1024 * 1024;
const MAX_ERROR_BODY: usize = 16 * 1024;

pub const TEST_INSTRUCTIONS: &str = "You are a connection test. Answer with exactly one word.";
pub const TEST_PROMPT: &str = "Reply with the word: ready";

// ─── Gate ────────────────────────────────────────────────────────────────────────────────────

/// Developer AI runs only in BillieWeather Mac Dev App (`variant::developer_ai_allowed`: exactly the Dev
/// identifier, never the shipped one).
pub fn developer_ai_allowed(identifier: &str) -> bool {
    crate::variant::developer_ai_allowed(identifier) && identifier != crate::variant::PRODUCTION_IDENTIFIER
}

pub fn gate(identifier: &str) -> AiResult<()> {
    if developer_ai_allowed(identifier) {
        Ok(())
    } else {
        Err(AiError::new("unavailable_here", "developer AI runs only in BillieWeather Mac Dev App"))
    }
}

/// What a command needs to know about the running app.
#[derive(Clone)]
pub struct Env {
    pub identifier: String,
    pub config_dir: PathBuf,
}

impl Env {
    pub fn from_app(app: &tauri::AppHandle) -> AiResult<Env> {
        use tauri::Manager;
        let identifier = app.config().identifier.clone();
        gate(&identifier)?;
        let config_dir = app.path().app_config_dir().map_err(|_| AiError::new("unknown", "no app config directory"))?;
        Ok(Env { identifier, config_dir })
    }
    pub fn cloud_secrets(&self) -> Keychain {
        Keychain { service: format!("{}.developer-ai.cloud", self.identifier) }
    }
    pub fn local_secrets(&self) -> Keychain {
        Keychain { service: format!("{}.developer-ai.local", self.identifier) }
    }
    pub fn settings(&self) -> Settings {
        Settings { path: self.config_dir.join("developer-ai.json") }
    }
}

// ─── Errors ──────────────────────────────────────────────────────────────────────────────────

/// `code` is an `AiErrorCode` of contract.ts. `detail` never contains a credential.
#[derive(Debug, Clone, PartialEq)]
pub struct AiError {
    pub code: &'static str,
    pub detail: Option<String>,
}

pub type AiResult<T> = Result<T, AiError>;

impl AiError {
    pub fn new(code: &'static str, detail: impl Into<String>) -> AiError {
        AiError { code, detail: Some(detail.into()) }
    }
    pub fn code(code: &'static str) -> AiError {
        AiError { code, detail: None }
    }
    /// The JSON string the WebView parses with `nativeError()`.
    pub fn to_json(&self, request_id: Option<&str>) -> String {
        let mut value = json!({ "code": self.code });
        if let Some(detail) = &self.detail {
            value["detail"] = json!(detail);
        }
        if let Some(id) = request_id {
            value["requestId"] = json!(id);
        }
        value.to_string()
    }
}

/// Removes anything that looks like a credential, then shortens the text.
pub fn redact(text: &str, secret: Option<&str>) -> String {
    let mut text = text.to_string();
    if let Some(secret) = secret.filter(|s| s.len() >= 4) {
        text = text.replace(secret, "[redacted]");
    }
    let words: Vec<String> = text
        .split(' ')
        .map(|word| {
            let core = word.trim_matches(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_'));
            let tokenish = core.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
            let keyish = core.starts_with("sk-") || core.starts_with("AIza") || core.starts_with("Bearer");
            if tokenish && (core.len() >= 32 || (keyish && core.len() >= 12)) {
                word.replace(core, "[redacted]")
            } else {
                word.to_string()
            }
        })
        .collect();
    let joined = words.join(" ");
    let clean: String = joined.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let clean = clean.trim();
    match clean.char_indices().nth(300) {
        Some((index, _)) => format!("{}…", &clean[..index]),
        None => clean.to_string(),
    }
}

/// The provider's own error message from a JSON error body, if there is one.
pub fn error_message(body: &str) -> Option<String> {
    let value: Value = serde_json::from_str(body).ok()?;
    let candidates = [
        value.pointer("/error/message"),
        value.pointer("/message"),
        value.pointer("/error"),
        value.pointer("/0/error/message"),
        value.pointer("/detail"),
    ];
    let found = candidates.into_iter().flatten().find_map(|v| v.as_str().map(str::to_string));
    found
}

/// HTTP status → AiErrorCode.
pub fn classify_status(status: u16, body: &str, secret: Option<&str>) -> AiError {
    let code = match status {
        401 => "reauthorization_required",
        403 => "permission_denied",
        402 | 429 => "usage_limit",
        408 | 504 => "timeout",
        400 | 404 | 405 | 409 | 413 | 415 | 422 => "unsupported_capability",
        500..=599 => "provider_unavailable",
        _ => "unknown",
    };
    let message = error_message(body).map(|m| redact(&m, secret));
    let detail = match message {
        Some(message) if !message.is_empty() => format!("HTTP {status}: {message}"),
        _ => format!("HTTP {status}"),
    };
    AiError::new(code, detail)
}

/// Transport failure → AiErrorCode. Never includes the URL (it is fixed or the user's own).
pub fn classify_transport(error: &reqwest::Error, local: bool) -> AiError {
    if error.is_timeout() {
        AiError::new("timeout", "the request timed out")
    } else if error.is_connect() && local {
        AiError::new("provider_unavailable", "nothing is listening at this endpoint on this Mac")
    } else if error.is_connect() {
        AiError::new("network", "could not connect to the provider")
    } else if error.is_body() || error.is_decode() {
        AiError::new("incomplete", "the response stopped before it was complete")
    } else {
        AiError::new("network", "the request failed")
    }
}

// ─── Messages and results ───────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Message {
    pub role: String,
    pub content: String,
}

/// `AiMessage[]` from the WebView: only user and assistant turns, bounded in size.
pub fn parse_input(input: Vec<Value>) -> AiResult<Vec<Message>> {
    let mut total = 0usize;
    let mut messages = Vec::with_capacity(input.len());
    for value in input {
        let message: Message = serde_json::from_value(value).map_err(|_| AiError::new("invalid_response", "each input item needs role and content"))?;
        if message.role != "user" && message.role != "assistant" {
            return Err(AiError::new("invalid_response", "input roles must be user or assistant"));
        }
        total += message.content.len();
        messages.push(message);
    }
    if messages.is_empty() {
        return Err(AiError::new("invalid_response", "input is empty"));
    }
    if total > MAX_INPUT_CHARS {
        return Err(AiError::new("unsupported_capability", "input is too large"));
    }
    Ok(messages)
}

pub fn test_messages() -> Vec<Message> {
    vec![Message { role: "user".into(), content: TEST_PROMPT.into() }]
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<u64>,
}

impl Usage {
    pub fn is_empty(&self) -> bool {
        self.input_tokens.is_none() && self.output_tokens.is_none()
    }
}

/// `AiStreamResult`.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StreamResult {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
}

/// `AiModel`.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub display_name: String,
    pub capabilities: Capabilities,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Capabilities {
    pub streaming: bool,
}

impl Model {
    pub fn new(id: impl Into<String>, display_name: impl Into<String>) -> Model {
        Model { id: id.into(), display_name: display_name.into(), capabilities: Capabilities { streaming: true } }
    }
}

pub type DeltaSink<'a> = &'a (dyn Fn(&str) + Send + Sync);

// ─── Cancellation ────────────────────────────────────────────────────────────────────────────

/// In-flight requests of one family (local or cloud), by WebView request id.
pub struct Requests(OnceLock<Mutex<HashMap<String, watch::Sender<bool>>>>);

impl Requests {
    pub const fn new() -> Requests {
        Requests(OnceLock::new())
    }
    fn map(&self) -> std::sync::MutexGuard<'_, HashMap<String, watch::Sender<bool>>> {
        self.0.get_or_init(Default::default).lock().unwrap_or_else(|poison| poison.into_inner())
    }
    pub fn register(&'static self, request_id: &str) -> AiResult<Registration> {
        let valid = !request_id.is_empty() && request_id.len() <= 128 && request_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
        if !valid {
            return Err(AiError::new("invalid_response", "invalid request id"));
        }
        let mut map = self.map();
        if map.contains_key(request_id) {
            return Err(AiError::new("invalid_response", "this request id is already streaming"));
        }
        let (sender, receiver) = watch::channel(false);
        map.insert(request_id.to_string(), sender);
        Ok(Registration { requests: self, id: request_id.to_string(), receiver })
    }
    /// Unknown ids are ignored: the request may already have finished.
    pub fn cancel(&self, request_id: &str) {
        if let Some(sender) = self.map().get(request_id) {
            let _ = sender.send(true);
        }
    }
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.map().len()
    }
}

/// Removes its entry when the request ends, however it ends.
pub struct Registration {
    requests: &'static Requests,
    id: String,
    receiver: watch::Receiver<bool>,
}

impl Registration {
    pub fn signal(&self) -> watch::Receiver<bool> {
        self.receiver.clone()
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        self.requests.map().remove(&self.id);
    }
}

pub async fn cancelled(mut signal: watch::Receiver<bool>) {
    if signal.wait_for(|cancelled| *cancelled).await.is_err() {
        std::future::pending::<()>().await;
    }
}

/// Runs `work` until it finishes, the request is cancelled, or the deadline passes. Dropping `work`
/// drops its connection (HTTP) or child process (`kill_on_drop`).
pub async fn guarded<T>(signal: watch::Receiver<bool>, deadline: Duration, work: impl Future<Output = AiResult<T>>) -> AiResult<T> {
    tokio::select! {
        result = work => result,
        _ = cancelled(signal) => Err(AiError::code("cancelled")),
        _ = tokio::time::sleep(deadline) => Err(AiError::new("timeout", "no complete answer before the deadline")),
    }
}

// ─── Server-sent events ──────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct SseEvent {
    pub event: String,
    pub data: String,
}

/// Incremental `text/event-stream` parser (LF or CRLF lines, multi-line data, comments).
#[derive(Default)]
pub struct Sse {
    buffer: Vec<u8>,
    event: String,
    data: Vec<String>,
}

impl Sse {
    pub fn push(&mut self, chunk: &[u8]) -> AiResult<Vec<SseEvent>> {
        self.buffer.extend_from_slice(chunk);
        let mut events = Vec::new();
        while let Some(position) = self.buffer.iter().position(|b| *b == b'\n') {
            let mut line: Vec<u8> = self.buffer.drain(..=position).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            let line = String::from_utf8_lossy(&line).into_owned();
            self.line(&line, &mut events);
        }
        if self.buffer.len() > MAX_SSE_BUFFER {
            return Err(AiError::new("invalid_response", "an event was too large"));
        }
        Ok(events)
    }

    /// The stream ended: a final event without its blank line still counts.
    pub fn finish(&mut self) -> Vec<SseEvent> {
        let mut events = Vec::new();
        if !self.buffer.is_empty() {
            let line = String::from_utf8_lossy(&std::mem::take(&mut self.buffer)).trim_end_matches('\r').to_string();
            self.line(&line, &mut events);
        }
        self.line("", &mut events);
        events
    }

    fn line(&mut self, line: &str, events: &mut Vec<SseEvent>) {
        if line.is_empty() {
            if !self.data.is_empty() {
                events.push(SseEvent { event: std::mem::take(&mut self.event), data: self.data.join("\n") });
                self.data.clear();
            } else {
                self.event.clear();
            }
            return;
        }
        if line.starts_with(':') {
            return;
        }
        let (field, value) = match line.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (line, ""),
        };
        match field {
            "data" => self.data.push(value.to_string()),
            "event" => self.event = value.to_string(),
            _ => {}
        }
    }
}

/// Fails with the provider's classified error unless the status is 2xx.
pub async fn ensure_success(response: reqwest::Response, local: bool, secret: Option<&str>) -> AiResult<reqwest::Response> {
    let status = response.status().as_u16();
    if (200..300).contains(&status) {
        return Ok(response);
    }
    let body = read_capped(response, local).await.unwrap_or_default();
    Err(classify_status(status, &body, secret))
}

pub async fn read_capped(mut response: reqwest::Response, local: bool) -> AiResult<String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| classify_transport(&e, local))? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_ERROR_BODY {
            bytes.truncate(MAX_ERROR_BODY);
            break;
        }
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Feeds each SSE event to `handle` until it reports the terminal event (`Ok(true)`) or the body ends.
/// Returns whether the terminal event was seen.
pub async fn read_sse(mut response: reqwest::Response, local: bool, mut handle: impl FnMut(SseEvent) -> AiResult<bool>) -> AiResult<bool> {
    let mut parser = Sse::default();
    while let Some(chunk) = response.chunk().await.map_err(|e| classify_transport(&e, local))? {
        for event in parser.push(&chunk)? {
            if handle(event)? {
                return Ok(true);
            }
        }
    }
    for event in parser.finish() {
        if handle(event)? {
            return Ok(true);
        }
    }
    Ok(false)
}

// ─── HTTP and endpoints ──────────────────────────────────────────────────────────────────────

pub fn http_client(local: bool) -> AiResult<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("BillieWeather-Dev/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(if local { PROBE_TIMEOUT } else { Duration::from_secs(10) });
    if local {
        builder = builder.no_proxy();
    }
    builder.build().map_err(|_| AiError::new("unknown", "the HTTP client could not start"))
}

pub fn is_loopback_host(host: &url::Host<&str>) -> bool {
    match host {
        url::Host::Domain(domain) => domain.eq_ignore_ascii_case("localhost"),
        url::Host::Ipv4(ip) => ip.is_loopback(),
        url::Host::Ipv6(ip) => ip.is_loopback(),
    }
}

/// Validates a user-entered base URL and returns it without a trailing slash, with `/v1` added when
/// no path was given. `local` endpoints must be on this Mac (loopback); others must be HTTPS unless
/// they are loopback.
pub fn normalize_endpoint(raw: &str, local: bool) -> AiResult<String> {
    let parsed = url::Url::parse(raw.trim()).map_err(|_| AiError::new("unsupported_capability", "the endpoint is not a valid URL"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AiError::new("unsupported_capability", "the endpoint must use http or https"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AiError::new("unsupported_capability", "the endpoint must not contain credentials"));
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(AiError::new("unsupported_capability", "the endpoint must not contain a query or fragment"));
    }
    let host = parsed.host().ok_or_else(|| AiError::new("unsupported_capability", "the endpoint has no host"))?;
    let loopback = is_loopback_host(&host);
    if local && !loopback {
        return Err(AiError::new("permission_denied", "local providers must listen on this Mac (127.0.0.1, ::1 or localhost)"));
    }
    if !local && !loopback && parsed.scheme() != "https" {
        return Err(AiError::new("permission_denied", "a remote endpoint must use https"));
    }
    let mut text = parsed.as_str().trim_end_matches('/').to_string();
    if parsed.path() == "/" || parsed.path().is_empty() {
        text.push_str("/v1");
    }
    Ok(text)
}

// ─── OpenAI-compatible chat completions ──────────────────────────────────────────────────────

pub struct ChatTarget<'a> {
    /// Base URL ending in the API version, e.g. `http://127.0.0.1:11434/v1`.
    pub base: &'a str,
    pub bearer: Option<&'a str>,
    pub local: bool,
}

pub fn chat_body(model: &str, instructions: &str, messages: &[Message]) -> Value {
    let mut list = Vec::with_capacity(messages.len() + 1);
    if !instructions.trim().is_empty() {
        list.push(json!({ "role": "system", "content": instructions }));
    }
    list.extend(messages.iter().map(|m| json!({ "role": m.role, "content": m.content })));
    json!({ "model": model, "messages": list, "stream": true, "stream_options": { "include_usage": true } })
}

/// Streams `/chat/completions`. Success needs `data: [DONE]` or a `stop` finish reason.
pub async fn chat_stream(client: &reqwest::Client, target: &ChatTarget<'_>, model: &str, instructions: &str, messages: &[Message], on_delta: DeltaSink<'_>) -> AiResult<StreamResult> {
    let mut request = client.post(format!("{}/chat/completions", target.base)).header("accept", "text/event-stream").json(&chat_body(model, instructions, messages));
    if let Some(token) = target.bearer {
        request = request.bearer_auth(token);
    }
    let response = request.send().await.map_err(|e| classify_transport(&e, target.local))?;
    let response = ensure_success(response, target.local, target.bearer).await?;
    let is_json = response.headers().get("content-type").and_then(|v| v.to_str().ok()).is_some_and(|v| v.starts_with("application/json"));
    if is_json {
        // A server that ignores `stream: true` answers with one completion object.
        let body = read_capped(response, target.local).await?;
        let value: Value = serde_json::from_str(&body).map_err(|_| AiError::new("invalid_response", "the answer was not JSON"))?;
        if value.get("error").is_some() {
            return Err(stream_error(&value, target.bearer));
        }
        let text = value.pointer("/choices/0/message/content").and_then(Value::as_str).ok_or_else(|| AiError::new("invalid_response", "the answer had no message"))?.to_string();
        on_delta(&text);
        return Ok(StreamResult { text, usage: chat_usage(&value), request_id: None });
    }
    let mut text = String::new();
    let mut finish: Option<String> = None;
    let mut usage = None;
    let done = read_sse(response, target.local, |event| {
        if event.data.trim() == "[DONE]" {
            return Ok(true);
        }
        let value: Value = serde_json::from_str(&event.data).map_err(|_| AiError::new("invalid_response", "an event was not JSON"))?;
        if value.get("error").is_some() {
            return Err(stream_error(&value, target.bearer));
        }
        if let Some(delta) = value.pointer("/choices/0/delta/content").and_then(Value::as_str) {
            if !delta.is_empty() {
                text.push_str(delta);
                on_delta(delta);
            }
        }
        if let Some(reason) = value.pointer("/choices/0/finish_reason").and_then(Value::as_str) {
            finish = Some(reason.to_string());
        }
        if let Some(found) = chat_usage(&value) {
            usage = Some(found);
        }
        Ok(false)
    })
    .await?;
    match finish.as_deref() {
        Some("length") => Err(AiError::new("incomplete", "the model stopped at its output limit")),
        Some("content_filter") => Err(AiError::new("incomplete", "the provider filtered the answer")),
        Some("stop") | Some("eos") | Some("end_turn") => Ok(StreamResult { text, usage, request_id: None }),
        _ if done => Ok(StreamResult { text, usage, request_id: None }),
        _ => Err(AiError::new("incomplete", "the stream ended before the answer was complete")),
    }
}

fn chat_usage(value: &Value) -> Option<Usage> {
    let usage = value.get("usage")?;
    let found = Usage { input_tokens: usage.get("prompt_tokens").and_then(Value::as_u64), output_tokens: usage.get("completion_tokens").and_then(Value::as_u64) };
    (!found.is_empty()).then_some(found)
}

/// `{"error": {...}}` inside a 200 stream.
pub fn stream_error(value: &Value, secret: Option<&str>) -> AiError {
    let error = value.get("error").unwrap_or(value);
    let message = error.get("message").and_then(Value::as_str).or_else(|| error.as_str()).unwrap_or("the provider reported an error");
    let kind = [error.get("code"), error.get("type"), error.get("status")]
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(str::to_string).or_else(|| v.as_u64().map(|n| n.to_string())))
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase();
    classify_text(&format!("{kind} {}", message.to_ascii_lowercase()), &redact(message, secret))
}

/// Maps an error description (from a stream event or a CLI) to an AiErrorCode.
pub fn classify_text(haystack: &str, detail: &str) -> AiError {
    let h = haystack.to_ascii_lowercase();
    let code = if ["401", "unauthorized", "authentication", "invalid api key", "invalid_api_key", "not logged in", "please run /login", "login required", "expired"].iter().any(|s| h.contains(s)) {
        "reauthorization_required"
    } else if ["403", "permission", "forbidden"].iter().any(|s| h.contains(s)) {
        "permission_denied"
    } else if ["429", "rate limit", "rate_limit", "quota", "usage limit", "insufficient", "billing", "credit"].iter().any(|s| h.contains(s)) {
        "usage_limit"
    } else if ["timeout", "timed out"].iter().any(|s| h.contains(s)) {
        "timeout"
    } else if ["model", "not found", "not_found", "unsupported", "invalid_request"].iter().any(|s| h.contains(s)) {
        "unsupported_capability"
    } else {
        "provider_unavailable"
    };
    AiError::new(code, detail.to_string())
}

/// `GET {base}/models` → `data[].id` (OpenAI-compatible).
pub async fn list_models(client: &reqwest::Client, base: &str, bearer: Option<&str>, local: bool, timeout: Duration) -> AiResult<Vec<Model>> {
    let mut request = client.get(format!("{base}/models")).timeout(timeout);
    if let Some(token) = bearer {
        request = request.bearer_auth(token);
    }
    let response = request.send().await.map_err(|e| classify_transport(&e, local))?;
    let response = ensure_success(response, local, bearer).await?;
    let body = read_capped_large(response, local).await?;
    parse_model_list(&body)
}

pub fn parse_model_list(body: &str) -> AiResult<Vec<Model>> {
    let value: Value = serde_json::from_str(body).map_err(|_| AiError::new("invalid_response", "the model list was not JSON"))?;
    let data = value.get("data").and_then(Value::as_array).ok_or_else(|| AiError::new("invalid_response", "the model list had no data"))?;
    let mut models: Vec<Model> = data
        .iter()
        .filter_map(|item| {
            let id = item.get("id").and_then(Value::as_str)?;
            let name = item.get("display_name").and_then(Value::as_str).unwrap_or(id);
            Some(Model::new(id, name))
        })
        .collect();
    models.sort_by(|a, b| a.id.cmp(&b.id));
    models.dedup_by(|a, b| a.id == b.id);
    Ok(models)
}

pub async fn read_capped_large(mut response: reqwest::Response, local: bool) -> AiResult<String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| classify_transport(&e, local))? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_SSE_BUFFER {
            return Err(AiError::new("invalid_response", "the response was too large"));
        }
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

// ─── Secrets (Keychain) ──────────────────────────────────────────────────────────────────────

pub trait Secrets: Send + Sync {
    fn get(&self, account: &str) -> AiResult<Option<String>>;
    fn set(&self, account: &str, secret: &str) -> AiResult<()>;
    fn delete(&self, account: &str) -> AiResult<()>;
}

/// Keychain service `<identifier>.developer-ai.cloud` / `.local`, account = provider id.
pub struct Keychain {
    pub service: String,
}

impl Keychain {
    fn entry(&self, account: &str) -> AiResult<keyring::Entry> {
        keyring::Entry::new(&self.service, account).map_err(|_| AiError::new("unknown", "keychain unavailable"))
    }
}

impl Secrets for Keychain {
    fn get(&self, account: &str) -> AiResult<Option<String>> {
        match self.entry(account)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(AiError::new("unknown", "keychain read failed")),
        }
    }
    fn set(&self, account: &str, secret: &str) -> AiResult<()> {
        self.entry(account)?.set_password(secret).map_err(|_| AiError::new("unknown", "keychain write failed"))
    }
    fn delete(&self, account: &str) -> AiResult<()> {
        match self.entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(AiError::new("unknown", "keychain delete failed")),
        }
    }
}

/// In-memory secrets for tests: never touches the real Keychain.
#[cfg(test)]
#[derive(Default)]
pub struct MemorySecrets(pub Mutex<HashMap<String, String>>);

#[cfg(test)]
impl Secrets for MemorySecrets {
    fn get(&self, account: &str) -> AiResult<Option<String>> {
        Ok(self.0.lock().unwrap().get(account).cloned())
    }
    fn set(&self, account: &str, secret: &str) -> AiResult<()> {
        self.0.lock().unwrap().insert(account.into(), secret.into());
        Ok(())
    }
    fn delete(&self, account: &str) -> AiResult<()> {
        self.0.lock().unwrap().remove(account);
        Ok(())
    }
}

/// A plausible API key or gateway token: no whitespace or control characters, bounded length.
pub fn validate_secret(secret: &str) -> AiResult<String> {
    let secret = secret.trim();
    if secret.len() < 8 || secret.len() > 1024 || secret.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(AiError::new("unsupported_capability", "that does not look like a valid key"));
    }
    Ok(secret.to_string())
}

// ─── Non-secret settings (app config dir) ───────────────────────────────────────────────────

/// `developer-ai.json` in the app's config folder: endpoints, last verification, last error. Never a secret.
pub struct Settings {
    pub path: PathBuf,
}

static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

impl Settings {
    pub fn load(&self) -> Value {
        std::fs::read_to_string(&self.path).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok()).filter(Value::is_object).unwrap_or_else(|| json!({}))
    }

    pub fn get(&self, section: &str, id: &str) -> Value {
        self.load().get(section).and_then(|s| s.get(id)).cloned().unwrap_or_else(|| json!({}))
    }

    /// Read-modify-write of `[section][id]` under a process-wide lock, written atomically.
    pub fn update(&self, section: &str, id: &str, change: impl FnOnce(&mut serde_json::Map<String, Value>)) -> AiResult<()> {
        let _guard = SETTINGS_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let mut root = self.load();
        let section_value = root.as_object_mut().unwrap().entry(section).or_insert_with(|| json!({}));
        if !section_value.is_object() {
            *section_value = json!({});
        }
        let entry = section_value.as_object_mut().unwrap().entry(id).or_insert_with(|| json!({}));
        if !entry.is_object() {
            *entry = json!({});
        }
        change(entry.as_object_mut().unwrap());
        write_atomic(&self.path, &serde_json::to_string_pretty(&root).unwrap_or_default()).map_err(|_| AiError::new("unknown", "settings could not be saved"))
    }
}

fn write_atomic(path: &Path, contents: &str) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let partial = path.with_extension(format!("json.{}.partial", std::process::id()));
    let result = (|| {
        let mut file = std::fs::File::create(&partial)?;
        file.write_all(contents.as_bytes())?;
        file.sync_all()?;
        std::fs::rename(&partial, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    result
}

// ─── Time ────────────────────────────────────────────────────────────────────────────────────

/// Current UTC time as ISO 8601 (`2026-11-30T12:00:00Z`).
pub fn now_iso() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    iso_from_unix(secs)
}

pub fn iso_from_unix(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    // Howard Hinnant's civil-from-days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", rem / 3600, (rem % 3600) / 60, rem % 60)
}

// ─── Consent binding and prompt screening ───────────────────────────────────────────────────

/// An opaque configuration revision: SHA-256 over the non-secret parts (provider, endpoint, whether a
/// key or token is saved, and the stamp of the last change). Never derived from secret material.
pub fn revision(parts: &[&str]) -> String {
    let joined = parts.join("\u{1f}");
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, joined.as_bytes());
    digest.as_ref()[..16].iter().map(|b| format!("{b:02x}")).collect()
}

/// A fresh value for every saved change (time plus random bytes), so two saves never share a revision.
pub fn change_stamp() -> String {
    use aws_lc_rs::rand::SecureRandom;
    let mut nonce = [0u8; 8];
    let _ = aws_lc_rs::rand::SystemRandom::new().fill(&mut nonce);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{nanos}-{}", nonce.iter().map(|b| format!("{b:02x}")).collect::<String>())
}

/// A stream bound to a consented configuration is refused once that configuration changed.
pub fn check_revision(expected: Option<&str>, current: &str) -> AiResult<()> {
    match expected {
        Some(expected) if expected != current => Err(AiError::new("consent_required", "config_changed")),
        _ => Ok(()),
    }
}

/// Refuses prompts that carry account numbers or credentials (`crate::ai_privacy`), before anything leaves the Mac.
pub fn refuse_sensitive(instructions: &str, messages: &[Message]) -> AiResult<()> {
    if crate::ai_privacy::sensitive(instructions) || messages.iter().any(|m| crate::ai_privacy::sensitive(&m.content)) {
        return Err(AiError::new("consent_required", crate::ai_privacy::SENSITIVE_DETAIL));
    }
    Ok(())
}
