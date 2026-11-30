//! The OAuth wire protocol: authorize URL, the loopback callback listener, and the token endpoint
//! (code exchange, refresh, revoke). Nothing here logs; the authorize URL carries id_token_hint and
//! must never be printed (see `redact`).
use super::config::{Endpoints, AGENT_NAME_HINT, CALLBACK_PATH, DYNAMIC_CLIENT_ID, SCOPES};
use super::crypto;
use super::error::AiError;
use serde::Deserialize;
use std::collections::HashMap;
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

/// Accepts connections on the loopback listener until one asks for /auth/callback, answers it with
/// a static page and returns its query parameters. Other paths (favicon, probes) get 404.
pub async fn wait_callback(listener: &TcpListener) -> Result<HashMap<String, String>, AiError> {
    loop {
        let (mut socket, _) = listener.accept().await.map_err(|_| AiError::detail("network", "callback listener failed"))?;
        let mut buffer = Vec::with_capacity(2048);
        let mut chunk = [0u8; 2048];
        let head = loop {
            let read = match tokio::time::timeout(std::time::Duration::from_secs(5), socket.read(&mut chunk)).await {
                Ok(Ok(n)) if n > 0 => n,
                _ => break None,
            };
            buffer.extend_from_slice(&chunk[..read]);
            if let Some(end) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
                break Some(String::from_utf8_lossy(&buffer[..end]).into_owned());
            }
            if buffer.len() > 16 * 1024 {
                break None;
            }
        };
        let Some(head) = head else { continue };
        let target = head.lines().next().and_then(|line| {
            let mut parts = line.split(' ');
            (parts.next() == Some("GET")).then(|| parts.next()).flatten().map(str::to_owned)
        });
        let parsed = target.and_then(|t| url::Url::parse(&format!("http://127.0.0.1{t}")).ok());
        match parsed {
            Some(url) if url.path() == CALLBACK_PATH => {
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{PAGE}",
                    PAGE.len()
                );
                let _ = socket.write_all(response.as_bytes()).await;
                let _ = socket.shutdown().await;
                return Ok(url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect());
            }
            _ => {
                let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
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
