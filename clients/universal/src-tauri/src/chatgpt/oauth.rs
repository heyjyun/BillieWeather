//! The OAuth wire protocol: authorize URL, the loopback callback listener, and the token endpoint
//! (code exchange, refresh, revoke). Nothing here logs; the authorize URL carries id_token_hint and
//! must never be printed (see `redact`).
use super::config::{Endpoints, AGENT_NAME_HINT, CALLBACK_PATH, DYNAMIC_CLIENT_ID, SCOPES};
use super::crypto;
use super::error::AiError;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

/// One sign-in attempt's secrets: fresh for every attempt.
pub struct Attempt {
    pub verifier: String,
    pub state: String,
    pub nonce: String,
    pub redirect_uri: String,
}

impl Attempt {
    pub fn new(port: u16) -> Self {
        Self {
            verifier: crypto::random_token(),
            state: crypto::random_token(),
            nonce: crypto::random_token(),
            redirect_uri: format!("http://127.0.0.1:{port}{CALLBACK_PATH}"),
        }
    }
}

pub struct AuthorizeRequest<'a> {
    /// `dynamic_agent_client` for a new registration, the saved issued client_id otherwise.
    pub client_id: &'a str,
    pub host_id: &'a str,
    pub id_token_hint: Option<&'a str>,
    pub login_hint: Option<&'a str>,
}

pub fn authorize_url(endpoints: &Endpoints, attempt: &Attempt, request: &AuthorizeRequest) -> Result<String, AiError> {
    let mut url = url::Url::parse(&endpoints.authorize).map_err(|_| AiError::detail("unknown", "invalid authorize endpoint"))?;
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("client_id", request.client_id);
        if request.client_id == DYNAMIC_CLIENT_ID {
            q.append_pair("agent_name_hint", AGENT_NAME_HINT);
        }
        q.append_pair("ext_agent_host_id", request.host_id);
        q.append_pair("response_type", "code");
        q.append_pair("redirect_uri", &attempt.redirect_uri);
        q.append_pair("scope", SCOPES);
        q.append_pair("resource", &endpoints.resource);
        q.append_pair("state", &attempt.state);
        q.append_pair("nonce", &attempt.nonce);
        q.append_pair("code_challenge", &crypto::pkce_challenge(&attempt.verifier));
        q.append_pair("code_challenge_method", "S256");
        q.append_pair("prompt", "consent");
        if let Some(hint) = request.id_token_hint.filter(|h| !h.is_empty()) {
            q.append_pair("id_token_hint", hint);
        }
        if let Some(hint) = request.login_hint {
            q.append_pair("login_hint", hint);
        }
    }
    Ok(url.into())
}

/// An authorize URL safe to show in a diagnostic: every value except the endpoint is removed.
#[allow(dead_code)]
pub fn redact(url: &str) -> String {
    match url::Url::parse(url) {
        Ok(mut parsed) => {
            let names: Vec<String> = parsed.query_pairs().map(|(k, _)| k.into_owned()).collect();
            parsed.query_pairs_mut().clear().extend_pairs(names.iter().map(|k| (k.as_str(), "…")));
            parsed.into()
        }
        Err(_) => "<authorize url>".into(),
    }
}

const PAGE: &str = "<!doctype html><meta charset=utf-8><title>BillieWeather Dev</title>\
<body style=\"font:16px -apple-system,system-ui;margin:3em\"><h1>BillieWeather Dev</h1>\
<p>You can close this window and return to BillieWeather Dev.</p></body>";

/// Constant-time comparison (for the callback `state`).
pub fn same_secret(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// How one loopback request was judged.
#[derive(Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Our callback: a GET of /auth/callback for Host 127.0.0.1:<port> carrying this attempt's state.
    Accept(HashMap<String, String>),
    /// Anything else (other path, wrong Host, missing or foreign state, malformed). Answered, then ignored.
    Reject(u16),
}

/// Judges one request head. Pure, so the rules are unit-tested directly.
pub fn judge(head: &str, port: u16, state: &str) -> Verdict {
    let mut lines = head.split("\r\n");
    let mut parts = lines.next().unwrap_or("").split(' ');
    let (Some("GET"), Some(target), Some(version)) = (parts.next(), parts.next(), parts.next()) else { return Verdict::Reject(400) };
    if !version.starts_with("HTTP/1.") || !target.starts_with('/') {
        return Verdict::Reject(400);
    }
    let hosts: Vec<&str> = lines.filter_map(|line| line.split_once(':')).filter(|(name, _)| name.trim().eq_ignore_ascii_case("host")).map(|(_, value)| value.trim()).collect();
    if hosts.len() != 1 || hosts[0] != format!("127.0.0.1:{port}") {
        return Verdict::Reject(400);
    }
    let Ok(url) = url::Url::parse(&format!("http://127.0.0.1:{port}{target}")) else { return Verdict::Reject(400) };
    if url.path() != CALLBACK_PATH {
        return Verdict::Reject(404);
    }
    let params: HashMap<String, String> = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    match params.get("state") {
        Some(given) if same_secret(given, state) => Verdict::Accept(params),
        _ => Verdict::Reject(400),
    }
}

const HEAD_LIMIT: usize = 16 * 1024;
const CONNECTION_DEADLINE: std::time::Duration = std::time::Duration::from_secs(3);

/// Serves one loopback connection within a short deadline and reports an accepted callback.
async fn serve(mut socket: tokio::net::TcpStream, port: u16, state: Arc<String>, found: tokio::sync::mpsc::Sender<HashMap<String, String>>, rejected: Arc<AtomicUsize>) {
    let work = async {
        let mut buffer = Vec::with_capacity(2048);
        let mut chunk = [0u8; 2048];
        let head = loop {
            let read = socket.read(&mut chunk).await.ok().filter(|n| *n > 0)?;
            buffer.extend_from_slice(&chunk[..read]);
            if let Some(end) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
                break String::from_utf8(buffer[..end].to_vec()).ok();
            }
            if buffer.len() > HEAD_LIMIT {
                break None;
            }
        };
        let verdict = head.map_or(Verdict::Reject(400), |head| judge(&head, port, &state));
        match verdict {
            Verdict::Accept(params) => {
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{PAGE}",
                    PAGE.len()
                );
                let _ = socket.write_all(response.as_bytes()).await;
                let _ = socket.shutdown().await;
                let _ = found.send(params).await;
            }
            Verdict::Reject(status) => {
                rejected.fetch_add(1, Ordering::SeqCst);
                let reason = if status == 404 { "Not Found" } else { "Bad Request" };
                let _ = socket.write_all(format!("HTTP/1.1 {status} {reason}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await;
                let _ = socket.shutdown().await;
            }
        }
        Some(())
    };
    let _ = tokio::time::timeout(CONNECTION_DEADLINE, work).await;
}

/// Listens until a request carries this attempt's state (see `judge`). Every other request is answered
/// (400/404) and ignored, so a hostile local process or web page cannot end the sign-in. Each connection
/// is served in its own task with a short deadline. The caller bounds the whole wait (login timeout).
/// `rejected` counts the ignored requests.
pub async fn wait_callback(listener: &TcpListener, state: &str, rejected: Arc<AtomicUsize>) -> Result<HashMap<String, String>, AiError> {
    let port = listener.local_addr().map_err(|_| AiError::detail("network", "callback listener failed"))?.port();
    let state = Arc::new(state.to_string());
    let (found, mut accepted) = tokio::sync::mpsc::channel(1);
    loop {
        tokio::select! {
            Some(params) = accepted.recv() => return Ok(params),
            connection = listener.accept() => {
                let (socket, peer) = connection.map_err(|_| AiError::detail("network", "callback listener failed"))?;
                if !peer.ip().is_loopback() {
                    continue;
                }
                tokio::spawn(serve(socket, port, state.clone(), found.clone(), rejected.clone()));
            }
        }
    }
}

#[derive(Deserialize)]
pub struct TokenResponse {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub id_token: Option<String>,
    pub token_type: Option<String>,
    pub expires_in: Option<i64>,
    pub scope: Option<String>,
}

impl std::fmt::Debug for TokenResponse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TokenResponse").field("expires_in", &self.expires_in).finish_non_exhaustive()
    }
}

/// Why a token request failed.
#[derive(Debug, PartialEq, Eq)]
pub enum TokenError {
    /// The refresh token (or code) can never work again: clear tokens and reauthorize.
    Terminal(String),
    /// The client registration is misconfigured.
    InvalidClient,
    /// Network or server trouble: keep credentials and retry later.
    Transient(AiError),
    /// Another 4xx error.
    Other(String),
}

const TERMINAL: [&str; 6] = ["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"];

async fn token_request(http: &reqwest::Client, endpoints: &Endpoints, form: &[(&str, &str)]) -> Result<TokenResponse, TokenError> {
    let response = http
        .post(&endpoints.token)
        .header("Accept", "application/json")
        .form(form)
        .send()
        .await
        .map_err(|_| TokenError::Transient(AiError::detail("network", "token endpoint unreachable")))?;
    let status = response.status();
    if status.is_server_error() || status.as_u16() == 429 {
        return Err(TokenError::Transient(AiError::detail("provider_unavailable", format!("token endpoint HTTP {}", status.as_u16()))));
    }
    let body = response.bytes().await.map_err(|_| TokenError::Transient(AiError::detail("network", "token response interrupted")))?;
    if status.is_success() {
        return serde_json::from_slice::<TokenResponse>(&body).map_err(|_| TokenError::Other("malformed token response".into()));
    }
    let error: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
    let code = error["error"].as_str().or_else(|| error["error"]["code"].as_str()).or_else(|| error["code"].as_str()).unwrap_or("").to_string();
    if TERMINAL.contains(&code.as_str()) {
        Err(TokenError::Terminal(code))
    } else if code == "invalid_client" {
        Err(TokenError::InvalidClient)
    } else {
        Err(TokenError::Other(if code.is_empty() { format!("HTTP {}", status.as_u16()) } else { code }))
    }
}

pub async fn exchange_code(http: &reqwest::Client, endpoints: &Endpoints, client_id: &str, code: &str, attempt: &Attempt) -> Result<TokenResponse, TokenError> {
    token_request(http, endpoints, &[
        ("grant_type", "authorization_code"),
        ("client_id", client_id),
        ("code", code),
        ("code_verifier", &attempt.verifier),
        ("redirect_uri", &attempt.redirect_uri),
        ("resource", &endpoints.resource),
    ])
    .await
}

pub async fn refresh(http: &reqwest::Client, endpoints: &Endpoints, client_id: &str, refresh_token: &str) -> Result<TokenResponse, TokenError> {
    token_request(http, endpoints, &[
        ("grant_type", "refresh_token"),
        ("client_id", client_id),
        ("refresh_token", refresh_token),
        ("resource", &endpoints.resource),
    ])
    .await
}

/// True only when the server confirmed (HTTP 200) the revocation.
pub async fn revoke(http: &reqwest::Client, endpoints: &Endpoints, client_id: &str, refresh_token: &str) -> bool {
    let sent = http
        .post(&endpoints.revoke)
        .form(&[("token", refresh_token), ("token_type_hint", "refresh_token"), ("client_id", client_id)])
        .send()
        .await;
    matches!(sent, Ok(response) if response.status().as_u16() == 200)
}

pub async fn fetch_jwks(http: &reqwest::Client, endpoints: &Endpoints) -> Result<serde_json::Value, AiError> {
    let response = http.get(&endpoints.jwks).send().await.map_err(|_| AiError::detail("network", "signing keys unreachable"))?;
    if !response.status().is_success() {
        return Err(AiError::detail("provider_unavailable", "signing keys unavailable"));
    }
    response.json().await.map_err(|_| AiError::detail("invalid_response", "signing keys unreadable"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_our_callback_is_accepted() {
        let ok = |target: &str, host: &str| judge(&format!("GET {target} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: x"), 5555, "s3cret");
        assert!(matches!(ok("/auth/callback?code=c&state=s3cret", "127.0.0.1:5555"), Verdict::Accept(p) if p["code"] == "c"));
        assert_eq!(ok("/auth/callback?code=c&state=other", "127.0.0.1:5555"), Verdict::Reject(400));
        assert_eq!(ok("/auth/callback?code=c", "127.0.0.1:5555"), Verdict::Reject(400));
        assert_eq!(ok("/auth/callback?state=s3cret", "localhost:5555"), Verdict::Reject(400));
        assert_eq!(ok("/auth/callback?state=s3cret", "127.0.0.1:5556"), Verdict::Reject(400));
        assert_eq!(ok("/auth/callback?state=s3cret", "evil.example"), Verdict::Reject(400));
        assert_eq!(ok("/favicon.ico", "127.0.0.1:5555"), Verdict::Reject(404));
        assert_eq!(judge("POST /auth/callback?state=s3cret HTTP/1.1\r\nHost: 127.0.0.1:5555", 5555, "s3cret"), Verdict::Reject(400));
        assert_eq!(judge("GET /auth/callback?state=s3cret HTTP/1.1", 5555, "s3cret"), Verdict::Reject(400), "no Host");
        assert_eq!(judge("GET /auth/callback?state=s3cret HTTP/1.1\r\nHost: 127.0.0.1:5555\r\nHost: 127.0.0.1:5555", 5555, "s3cret"), Verdict::Reject(400));
        assert_eq!(judge("garbage", 5555, "s3cret"), Verdict::Reject(400));
        assert!(same_secret("abc", "abc") && !same_secret("abc", "abd") && !same_secret("abc", "ab"));
    }

    #[test]
    fn redaction_removes_every_value() {
        let endpoints = Endpoints::default();
        let attempt = Attempt::new(5555);
        let url = authorize_url(&endpoints, &attempt, &AuthorizeRequest { client_id: "oaiapp_x", host_id: "urn:uuid:1", id_token_hint: Some("eyJsecret"), login_hint: None }).unwrap();
        assert!(url.contains("eyJsecret"));
        let redacted = redact(&url);
        assert!(!redacted.contains("eyJsecret") && !redacted.contains(&attempt.state) && !redacted.contains("oaiapp_x"), "{redacted}");
        assert!(redacted.starts_with("https://auth.openai.com/api/accounts/authorize?"));
    }
}
