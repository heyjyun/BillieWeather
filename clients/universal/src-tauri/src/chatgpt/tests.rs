//! MOCKED end-to-end tests of Sign in with ChatGPT. Every OpenAI endpoint (authorize via a simulated
//! browser, token, revoke, JWKS, /v1/models, /v1/responses) is a local mock HTTP server on 127.0.0.1;
//! credentials live in `MemorySecrets`, never the Keychain. No real OpenAI request is made.
use super::config::{Endpoints, Settings, DYNAMIC_CLIENT_ID};
use super::crypto::{b64url_encode, now_unix, pkce_challenge};
use super::service::{Browser, EventSink, Service, DELTA_EVENT, STATUS_EVENT};
use super::store::{self, Credential, MemorySecrets, SecretStore};
use super::api::Message;
use super::error::AiError;
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{KeyPair, RsaKeyPair, RSA_PKCS1_SHA256};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

// ── mock OpenAI ─────────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq)]
enum IdMode {
    Good,
    BadSignature,
    WrongAudience,
    Expired,
    WrongNonce,
    WrongIssuer,
    AlgNone,
    Hs256,
}

enum Plan {
    /// SSE chunks, each after a delay (ms). The connection closes after the last one.
    Sse(Vec<(u64, String)>),
    /// A non-2xx JSON reply.
    Status(u16, Value),
}

struct MockState {
    client_id: String,
    sub: String,
    email: String,
    scope: String,
    expires_in: i64,
    id_mode: IdMode,
    nonce: Option<String>,
    authorize: Vec<HashMap<String, String>>,
    token_forms: Vec<HashMap<String, String>>,
    serial: usize,
    access: String,
    refresh: String,
    refresh_count: usize,
    refresh_delay_ms: u64,
    refresh_error: Option<(u16, Value)>,
    revoke_status: u16,
    revoke_forms: Vec<HashMap<String, String>>,
    models: Value,
    plans: VecDeque<Plan>,
    response_bodies: Vec<Value>,
    unauthorized_requests: usize,
}

struct Mock {
    state: Arc<Mutex<MockState>>,
    base: String,
}

fn test_key() -> &'static RsaKeyPair {
    static KEY: OnceLock<RsaKeyPair> = OnceLock::new();
    KEY.get_or_init(|| RsaKeyPair::generate(aws_lc_rs::rsa::KeySize::Rsa2048).unwrap())
}

fn other_key() -> &'static RsaKeyPair {
    static KEY: OnceLock<RsaKeyPair> = OnceLock::new();
    KEY.get_or_init(|| RsaKeyPair::generate(aws_lc_rs::rsa::KeySize::Rsa2048).unwrap())
}

/// (n, e) from a DER RSAPublicKey (RFC 8017): SEQUENCE { INTEGER n, INTEGER e }.
fn rsa_components(der: &[u8]) -> (Vec<u8>, Vec<u8>) {
    fn read(der: &[u8], at: &mut usize) -> Vec<u8> {
        let _tag = der[*at];
        *at += 1;
        let mut len = der[*at] as usize;
        *at += 1;
        if len & 0x80 != 0 {
            let bytes = len & 0x7f;
            len = 0;
            for _ in 0..bytes {
                len = len << 8 | der[*at] as usize;
                *at += 1;
            }
        }
        let value = der[*at..*at + len].to_vec();
        *at += len;
        value
    }
    let mut at = 0;
    let body = read(der, &mut at);
    let mut i = 0;
    let strip = |v: Vec<u8>| v.into_iter().skip_while(|b| *b == 0).collect::<Vec<u8>>();
    let n = strip(read(&body, &mut i));
    let e = strip(read(&body, &mut i));
    (n, e)
}

fn jwks() -> Value {
    let (n, e) = rsa_components(test_key().public_key().as_ref());
    json!({ "keys": [{ "kty": "RSA", "kid": "k1", "alg": "RS256", "use": "sig", "n": b64url_encode(&n), "e": b64url_encode(&e) }] })
}

const ISSUER: &str = "https://auth.openai.com";

fn mint_id_token(state: &MockState, nonce: Option<&str>) -> String {
    let header = b64url_encode(match state.id_mode {
        IdMode::AlgNone => br#"{"alg":"none","kid":"k1","typ":"JWT"}"#.as_slice(),
        IdMode::Hs256 => br#"{"alg":"HS256","kid":"k1","typ":"JWT"}"#.as_slice(),
        _ => br#"{"alg":"RS256","kid":"k1","typ":"JWT"}"#.as_slice(),
    });
    let issuer = if state.id_mode == IdMode::WrongIssuer { "https://auth.example.test" } else { ISSUER };
    let aud = if state.id_mode == IdMode::WrongAudience { "oaiapp_someone_else".to_string() } else { state.client_id.clone() };
    let exp = if state.id_mode == IdMode::Expired { now_unix() - 3600 } else { now_unix() + 3600 };
    let nonce = if state.id_mode == IdMode::WrongNonce { Some("not-the-nonce") } else { nonce };
    let mut claims = json!({ "iss": issuer, "aud": aud, "sub": state.sub, "email": state.email, "exp": exp, "iat": now_unix() });
    if let Some(nonce) = nonce {
        claims["nonce"] = json!(nonce);
    }
    let payload = b64url_encode(claims.to_string().as_bytes());
    let signing_input = format!("{header}.{payload}");
    match state.id_mode {
        IdMode::AlgNone => return format!("{signing_input}."),
        IdMode::Hs256 => {
            // The classic confusion attack: HMAC keyed with the public RSA modulus.
            let (n, _) = rsa_components(test_key().public_key().as_ref());
            let tag = aws_lc_rs::hmac::sign(&aws_lc_rs::hmac::Key::new(aws_lc_rs::hmac::HMAC_SHA256, &n), signing_input.as_bytes());
            return format!("{signing_input}.{}", b64url_encode(tag.as_ref()));
        }
        _ => {}
    }
    let key = if state.id_mode == IdMode::BadSignature { other_key() } else { test_key() };
    let mut signature = vec![0; key.public_modulus_len()];
    key.sign(&RSA_PKCS1_SHA256, &SystemRandom::new(), signing_input.as_bytes(), &mut signature).unwrap();
    format!("{signing_input}.{}", b64url_encode(&signature))
}

fn form(body: &[u8]) -> HashMap<String, String> {
    url::form_urlencoded::parse(body).map(|(k, v)| (k.into_owned(), v.into_owned())).collect()
}

fn json_reply(status: u16, body: &Value, extra: &str) -> Vec<u8> {
    let text = body.to_string();
    format!("HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{extra}Connection: close\r\n\r\n{text}", text.len()).into_bytes()
}

fn sse(events: &[Value]) -> Plan {
    Plan::Sse(events.iter().map(|e| (0, format!("event: {}\ndata: {}\n\n", e["type"].as_str().unwrap(), e))).collect())
}

fn delta(text: &str) -> Value {
    json!({ "type": "response.output_text.delta", "delta": text })
}

fn completed() -> Value {
    json!({ "type": "response.completed", "response": { "status": "completed", "usage": { "input_tokens": 12, "output_tokens": 3 } } })
}

impl Mock {
    async fn start() -> Mock {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let state = Arc::new(Mutex::new(MockState {
            client_id: "oaiapp_test1".into(),
            sub: "user-A".into(),
            email: "a@example.test".into(),
            scope: "chatgpt.tokens.use.direct email offline_access openid profile resource.invoke".into(),
            expires_in: 3600,
            id_mode: IdMode::Good,
            nonce: None,
            authorize: vec![],
            token_forms: vec![],
            serial: 0,
            access: String::new(),
            refresh: String::new(),
            refresh_count: 0,
            refresh_delay_ms: 0,
            refresh_error: None,
            revoke_status: 200,
            revoke_forms: vec![],
            models: json!({ "models": [
                { "slug": "gpt-test-main", "display_name": "GPT Test Main", "visibility": "list" },
                { "slug": "gpt-hidden", "display_name": "Hidden", "visibility": "hide" },
                { "slug": "gpt-test-mini", "display_name": "GPT Test Mini", "visibility": "list" },
                { "slug": "gpt-internal" }
            ] }),
            plans: VecDeque::new(),
            response_bodies: vec![],
            unauthorized_requests: 0,
        }));
        let shared = state.clone();
        tokio::spawn(async move {
            loop {
                let Ok((socket, _)) = listener.accept().await else { return };
                let state = shared.clone();
                tokio::spawn(async move { serve(socket, state).await });
            }
        });
        Mock { state, base }
    }

    fn endpoints(&self) -> Endpoints {
        Endpoints {
            issuer: ISSUER.into(),
            authorize: format!("{}/authorize", self.base),
            token: format!("{}/oauth/token", self.base),
            revoke: format!("{}/oauth/revoke", self.base),
            jwks: format!("{}/jwks", self.base),
            api_base: format!("{}/v1", self.base),
            resource: "https://api.openai.com/v1".into(),
        }
    }

    fn with<R>(&self, f: impl FnOnce(&mut MockState) -> R) -> R {
        f(&mut self.state.lock().unwrap())
    }
}

fn issue(state: &mut MockState, nonce: Option<String>) -> Value {
    state.serial += 1;
    state.access = format!("at-{}", state.serial);
    state.refresh = format!("rt-{}", state.serial);
    json!({
        "access_token": state.access, "refresh_token": state.refresh, "id_token": mint_id_token(state, nonce.as_deref()),
        "token_type": "Bearer", "expires_in": state.expires_in, "scope": state.scope,
    })
}

async fn serve(mut socket: tokio::net::TcpStream, state: Arc<Mutex<MockState>>) {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        let Ok(n) = socket.read(&mut chunk).await else { return };
        if n == 0 {
            return;
        }
        buffer.extend_from_slice(&chunk[..n]);
        if let Some(end) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
            break end;
        }
    };
    let head = String::from_utf8_lossy(&buffer[..head_end]).to_string();
    let length = head.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap())).unwrap_or(0);
    while buffer.len() < head_end + 4 + length {
        let Ok(n) = socket.read(&mut chunk).await else { return };
        if n == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..n]);
    }
    let body = buffer[head_end + 4..].to_vec();
    let mut first = head.lines().next().unwrap().split(' ');
    let (method, path) = (first.next().unwrap().to_string(), first.next().unwrap().to_string());
    let bearer = head.lines().find_map(|l| l.strip_prefix("authorization: Bearer ").or_else(|| l.strip_prefix("Authorization: Bearer "))).map(str::to_owned);

    let reply: Result<Vec<u8>, Plan> = match (method.as_str(), path.as_str()) {
        ("GET", "/jwks") => Ok(json_reply(200, &jwks(), "")),
        ("POST", "/oauth/token") => {
            let fields = form(&body);
            let delay = state.lock().unwrap().refresh_delay_ms;
            if fields.get("grant_type").map(String::as_str) == Some("refresh_token") && delay > 0 {
                tokio::time::sleep(Duration::from_millis(delay)).await;
            }
            let mut s = state.lock().unwrap();
            s.token_forms.push(fields.clone());
            match fields.get("grant_type").map(String::as_str) {
                Some("authorization_code") => {
                    if fields.get("client_id") != Some(&s.client_id) || fields.get("code").map(String::as_str) != Some("code-1") {
                        Ok(json_reply(400, &json!({ "error": "invalid_grant" }), ""))
                    } else {
                        let nonce = s.nonce.clone();
                        Ok(json_reply(200, &issue(&mut s, nonce), ""))
                    }
                }
                Some("refresh_token") => {
                    s.refresh_count += 1;
                    if let Some((status, body)) = s.refresh_error.clone() {
                        Ok(json_reply(status, &body, ""))
                    } else if fields.get("refresh_token") != Some(&s.refresh) {
                        Ok(json_reply(400, &json!({ "error": "refresh_token_reused" }), ""))
                    } else {
                        let mut tokens = issue(&mut s, None);
                        tokens.as_object_mut().unwrap().remove("id_token");
                        Ok(json_reply(200, &tokens, ""))
                    }
                }
                _ => Ok(json_reply(400, &json!({ "error": "unsupported_grant_type" }), "")),
            }
        }
        ("POST", "/oauth/revoke") => {
            let mut s = state.lock().unwrap();
            s.revoke_forms.push(form(&body));
            let status = s.revoke_status;
            Ok(format!("HTTP/1.1 {status} X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").into_bytes())
        }
        ("GET", "/v1/models") => {
            let mut s = state.lock().unwrap();
            if bearer.as_deref() != Some(s.access.as_str()) {
                s.unauthorized_requests += 1;
                Ok(json_reply(401, &json!({ "detail": "invalid token" }), ""))
            } else {
                Ok(json_reply(200, &s.models, ""))
            }
        }
        ("POST", "/v1/responses") => {
            let mut s = state.lock().unwrap();
            s.response_bodies.push(serde_json::from_slice(&body).unwrap_or_default());
            if bearer.as_deref() != Some(s.access.as_str()) {
                s.unauthorized_requests += 1;
                Ok(json_reply(401, &json!({ "detail": "invalid token" }), "x-request-id: req_unauth\r\n"))
            } else {
                match s.plans.pop_front().unwrap_or_else(|| sse(&[delta("ready"), completed()])) {
                    Plan::Status(status, body) => Ok(json_reply(status, &body, "x-request-id: req_err\r\n")),
                    plan => Err(plan),
                }
            }
        }
        _ => Ok(json_reply(404, &json!({}), "")),
    };
    match reply {
        Ok(bytes) => {
            let _ = socket.write_all(&bytes).await;
        }
        Err(Plan::Sse(chunks)) => {
            let _ = socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nx-request-id: req_stream\r\nConnection: close\r\n\r\n").await;
            for (delay, chunk) in chunks {
                if delay > 0 {
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                }
                if socket.write_all(chunk.as_bytes()).await.is_err() {
                    return;
                }
                let _ = socket.flush().await;
            }
        }
        Err(Plan::Status(..)) => unreachable!(),
    }
    let _ = socket.shutdown().await;
}

// ── simulated browser and event recorder ────────────────────────────────────────────────────────

#[derive(Clone)]
enum Callback {
    /// The user approves; the callback carries this client_id (None = omitted) and state (None = the real one).
    Approve { client_id: Option<String>, state: Option<String> },
    Deny,
    /// The user never finishes.
    Silent,
    /// Before the browser even opens, a local attacker sends requests (foreign state, wrong Host, garbage,
    /// another path); then the user approves.
    HostileThenApprove,
}

struct TestBrowser {
    mock: Arc<Mutex<MockState>>,
    mode: Mutex<Callback>,
    opened: Mutex<Vec<String>>,
    hostile: Mutex<Vec<std::net::TcpStream>>,
}

impl TestBrowser {
    fn new(mock: &Mock) -> Arc<Self> {
        Arc::new(Self { mock: mock.state.clone(), mode: Mutex::new(Callback::Approve { client_id: Some("oaiapp_test1".into()), state: None }), opened: Mutex::default(), hostile: Mutex::default() })
    }
    fn set(&self, mode: Callback) {
        *self.mode.lock().unwrap() = mode;
    }
}

impl Browser for TestBrowser {
    fn open(&self, url: &str) -> Result<(), AiError> {
        self.opened.lock().unwrap().push(url.to_string());
        let params: HashMap<String, String> = url::Url::parse(url).unwrap().query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        {
            let mut mock = self.mock.lock().unwrap();
            mock.nonce = params.get("nonce").cloned();
            mock.authorize.push(params.clone());
        }
        let mode = self.mode.lock().unwrap().clone();
        let redirect_url = url::Url::parse(&params["redirect_uri"]).unwrap();
        let port = redirect_url.port().unwrap();
        if let Callback::HostileThenApprove = mode {
            // Written synchronously, before open() returns: these sit in the listener's backlog first.
            use std::io::Write;
            let hostile = [
                format!("GET /auth/callback?code=evil&state=forged HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
                format!("GET /auth/callback?code=evil&state={} HTTP/1.1\r\nHost: evil.example\r\n\r\n", params["state"]),
                format!("GET /auth/callback?error=access_denied HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
                format!("GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
                "\x16\x03\x01 garbage\r\n\r\n".to_string(),
            ];
            let mut sockets = self.hostile.lock().unwrap();
            for request in hostile {
                let mut socket = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
                socket.write_all(request.as_bytes()).unwrap();
                sockets.push(socket);
            }
        }
        let query = match mode {
            Callback::Silent => return Ok(()),
            Callback::Deny => format!("error=access_denied&state={}", params["state"]),
            Callback::HostileThenApprove => format!("code=code-1&state={}&client_id=oaiapp_test1", params["state"]),
            Callback::Approve { client_id, state } => {
                let mut q = format!("code=code-1&scope=chatgpt.tokens.use.direct+email+offline_access+openid+profile+resource.invoke&state={}", state.unwrap_or(params["state"].clone()));
                if let Some(id) = client_id {
                    q.push_str(&format!("&client_id={id}"));
                }
                q
            }
        };
        let redirect = params["redirect_uri"].clone();
        tokio::spawn(async move {
            let _ = reqwest::get(format!("{redirect}?{query}")).await;
        });
        Ok(())
    }
}

#[derive(Default)]
struct Recorder(Mutex<Vec<(String, Value)>>);
impl EventSink for Recorder {
    fn emit(&self, event: &str, payload: Value) {
        self.0.lock().unwrap().push((event.to_string(), payload));
    }
}
impl Recorder {
    fn states(&self) -> Vec<String> {
        self.0.lock().unwrap().iter().filter(|(e, _)| e == STATUS_EVENT).map(|(_, p)| p["state"].as_str().unwrap().to_string()).collect()
    }
}

struct Rig {
    mock: Mock,
    browser: Arc<TestBrowser>,
    events: Arc<Recorder>,
    secrets: Arc<MemorySecrets>,
    dir: PathBuf,
    service: Arc<Service>,
}

fn temp_dir() -> PathBuf {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!("bw-chatgpt-mock-{}-{}", std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst)));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn settings(mock: &Mock) -> Settings {
    Settings { verify_after_login: true, endpoints: mock.endpoints(), login_timeout: Duration::from_secs(5), refresh_backoff: vec![Duration::from_millis(5)], ..Settings::default() }
}

impl Rig {
    async fn new() -> Rig {
        let mock = Mock::start().await;
        Self::with_settings(mock, |s| s).await
    }

    async fn with_settings(mock: Mock, change: impl FnOnce(Settings) -> Settings) -> Rig {
        let browser = TestBrowser::new(&mock);
        let events = Arc::new(Recorder::default());
        let secrets = Arc::new(MemorySecrets::default());
        let dir = temp_dir();
        let service = Arc::new(Service::new(change(settings(&mock)), dir.clone(), secrets.clone(), events.clone(), browser.clone()).unwrap());
        Rig { mock, browser, events, secrets, dir, service }
    }

    async fn login(&self, key: Option<&str>) -> Result<Value, AiError> {
        let (status, handle) = self.service.begin_login(key.map(str::to_owned)).await?;
        assert_eq!(status["state"], "waiting_for_authorization");
        tokio::time::timeout(Duration::from_secs(10), handle).await.expect("sign-in finished").unwrap()
    }

    fn key(&self) -> String {
        self.service.status()["account"]["key"].as_str().unwrap().to_string()
    }

    fn credential(&self, key: &str) -> Credential {
        store::load_credential(self.secrets.as_ref(), key).unwrap().unwrap()
    }

    fn expire_soon(&self, key: &str, at: i64) {
        let mut credential = self.credential(key);
        credential.expires_at = at;
        store::save_credential(self.secrets.as_ref(), key, &credential).unwrap();
    }

    fn token_requests(&self) -> usize {
        self.mock.with(|s| s.token_forms.len())
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn user(text: &str) -> Vec<Message> {
    vec![Message { role: "user".into(), content: text.into() }]
}

// ── sign-in ─────────────────────────────────────────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread")]
async fn mocked_registration_signs_in_verifies_and_keeps_tokens_out_of_the_webview() {
    let rig = Rig::new().await;
    let status = rig.login(None).await.unwrap();
    assert_eq!(status["state"], "connected", "{status}");
    assert_eq!(status["planUsageGranted"], true);
    assert!(status["verifiedAt"].as_str().unwrap().ends_with('Z'));
    assert_eq!(status["account"]["label"], "a@example.test");
    assert_eq!(status["selectedModel"], "gpt-test-main");

    let authorize = rig.mock.with(|s| s.authorize[0].clone());
    assert_eq!(authorize["client_id"], DYNAMIC_CLIENT_ID);
    assert_eq!(authorize["agent_name_hint"], "BillieWeather");
    assert!(authorize["ext_agent_host_id"].starts_with("urn:uuid:"));
    assert_eq!(authorize["response_type"], "code");
    assert_eq!(authorize["code_challenge_method"], "S256");
    assert_eq!(authorize["resource"], "https://api.openai.com/v1");
    assert_eq!(authorize["scope"], "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct");
    assert!(authorize["redirect_uri"].starts_with("http://127.0.0.1:") && authorize["redirect_uri"].ends_with("/auth/callback"));
    assert!(!authorize.contains_key("id_token_hint"));

    let exchange = rig.mock.with(|s| s.token_forms[0].clone());
    assert_eq!(exchange["grant_type"], "authorization_code");
    assert_eq!(exchange["client_id"], "oaiapp_test1", "the issued client_id, never dynamic_agent_client");
    assert_eq!(exchange["redirect_uri"], authorize["redirect_uri"]);
    assert_eq!(exchange["resource"], "https://api.openai.com/v1");
    assert_eq!(pkce_challenge(&exchange["code_verifier"]), authorize["code_challenge"]);

    let key = rig.key();
    assert_eq!(key, store::account_key("oaiapp_test1", "user-A"));
    let credential = rig.credential(&key);
    assert_eq!((credential.access_token.as_str(), credential.refresh_token.as_str()), ("at-1", "rt-1"));
    assert_eq!(credential.client_id, "oaiapp_test1");

    let index = std::fs::read_to_string(rig.dir.join("chatgpt-accounts.json")).unwrap();
    assert!(index.contains("oaiapp_test1") && index.contains("user-A"));
    for secret in ["at-1", "rt-1", &credential.id_token] {
        assert!(!index.contains(secret));
        assert!(!rig.events.0.lock().unwrap().iter().any(|(_, p)| p.to_string().contains(secret)));
    }
    let states = rig.events.states();
    for expected in ["waiting_for_authorization", "testing", "connected"] {
        assert!(states.contains(&expected.to_string()), "{states:?}");
    }
    // The verification was a synthetic, non-financial prompt with the documented body.
    let body = rig.mock.with(|s| s.response_bodies[0].clone());
    assert_eq!(body["store"], false);
    assert!(body["instructions"].as_str().unwrap().contains("connection check"));
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_cancel_ends_the_attempt_and_allows_a_new_one() {
    let rig = Rig::new().await;
    rig.browser.set(Callback::Silent);
    let (_, handle) = rig.service.begin_login(None).await.unwrap();
    let status = rig.service.cancel_login();
    assert_eq!(status["state"], "not_connected");
    assert_eq!(handle.await.unwrap().unwrap_err().code, "cancelled");
    let (_, handle) = rig.service.begin_login(None).await.expect("a new attempt after cancel");
    rig.service.cancel_login();
    let _ = handle.await;
    assert_eq!(rig.token_requests(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_duplicate_login_is_refused() {
    let rig = Rig::new().await;
    rig.browser.set(Callback::Silent);
    let (_, handle) = rig.service.begin_login(None).await.unwrap();
    assert_eq!(rig.service.begin_login(None).await.unwrap_err().code, "login_in_progress");
    assert_eq!(rig.browser.opened.lock().unwrap().len(), 1);
    rig.service.cancel_login();
    let _ = handle.await;
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_login_times_out() {
    let mock = Mock::start().await;
    let rig = Rig::with_settings(mock, |s| Settings { login_timeout: Duration::from_millis(200), ..s }).await;
    rig.browser.set(Callback::Silent);
    assert_eq!(rig.login(None).await.unwrap_err().code, "timeout");
    assert_eq!(rig.service.status()["state"], "failed");
    assert_eq!(rig.service.status()["errorCode"], "timeout");
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_callback_with_another_state_is_ignored_until_the_timeout() {
    let mock = Mock::start().await;
    let rig = Rig::with_settings(mock, |s| Settings { login_timeout: Duration::from_millis(1500), ..s }).await;
    rig.browser.set(Callback::Approve { client_id: Some("oaiapp_test1".into()), state: Some("forged".into()) });
    let error = rig.login(None).await.unwrap_err();
    assert_eq!(error.code, "timeout");
    assert!(error.detail.unwrap().contains("1 unexpected"));
    assert_eq!(rig.token_requests(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_hostile_requests_before_the_browser_opens_do_not_end_the_sign_in() {
    let rig = Rig::new().await;
    rig.browser.set(Callback::HostileThenApprove);
    let status = rig.login(None).await.unwrap();
    assert_eq!(status["state"], "connected");
    assert_eq!(rig.mock.with(|s| s.token_forms.iter().filter(|f| f["grant_type"] == "authorization_code").count()), 1);
    assert_eq!(rig.mock.with(|s| s.token_forms[0]["code"].clone()), "code-1", "the attacker's code was never exchanged");
    // Each hostile request was answered with an error (and none reached the exchange).
    use std::io::Read;
    for socket in rig.browser.hostile.lock().unwrap().iter_mut() {
        socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut answer = String::new();
        let _ = socket.read_to_string(&mut answer);
        assert!(answer.starts_with("HTTP/1.1 400") || answer.starts_with("HTTP/1.1 404"), "{answer}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_callback_for_another_host_is_ignored() {
    let mock = Mock::start().await;
    let rig = Rig::with_settings(mock, |s| Settings { login_timeout: Duration::from_millis(1500), ..s }).await;
    rig.browser.set(Callback::Silent);
    let (_, handle) = rig.service.begin_login(None).await.unwrap();
    let params: HashMap<String, String> = url::Url::parse(&rig.browser.opened.lock().unwrap()[0]).unwrap().query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    let redirect = url::Url::parse(&params["redirect_uri"]).unwrap();
    let mut socket = tokio::net::TcpStream::connect(("127.0.0.1", redirect.port().unwrap())).await.unwrap();
    socket.write_all(format!("GET /auth/callback?code=code-1&client_id=oaiapp_test1&state={} HTTP/1.1\r\nHost: localhost:{}\r\n\r\n", params["state"], redirect.port().unwrap()).as_bytes()).await.unwrap();
    let mut answer = String::new();
    socket.read_to_string(&mut answer).await.unwrap();
    assert!(answer.starts_with("HTTP/1.1 400"), "{answer}");
    assert_eq!(handle.await.unwrap().unwrap_err().code, "timeout");
    assert_eq!(rig.token_requests(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_id_token_with_another_nonce_is_rejected() {
    let rig = Rig::new().await;
    rig.mock.with(|s| s.id_mode = IdMode::WrongNonce);
    assert_eq!(rig.login(None).await.unwrap_err().code, "nonce_mismatch");
    assert!(rig.service.status().get("account").is_none());
    assert!(rig.secrets.0.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_access_denied_stops_without_exchange() {
    let rig = Rig::new().await;
    rig.browser.set(Callback::Deny);
    assert_eq!(rig.login(None).await.unwrap_err().code, "access_denied");
    assert_eq!(rig.token_requests(), 0);
    assert_eq!(rig.service.status()["errorCode"], "access_denied");
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_registration_without_issued_client_id_is_incomplete() {
    let rig = Rig::new().await;
    rig.browser.set(Callback::Approve { client_id: None, state: None });
    assert_eq!(rig.login(None).await.unwrap_err().code, "registration_incomplete");
    rig.browser.set(Callback::Approve { client_id: Some(DYNAMIC_CLIENT_ID.into()), state: None });
    assert_eq!(rig.login(None).await.unwrap_err().code, "registration_incomplete");
    assert_eq!(rig.token_requests(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_bad_id_tokens_are_rejected() {
    for mode in [IdMode::BadSignature, IdMode::WrongAudience, IdMode::Expired, IdMode::WrongIssuer, IdMode::AlgNone, IdMode::Hs256] {
        let rig = Rig::new().await;
        rig.mock.with(|s| s.id_mode = mode);
        let error = rig.login(None).await.unwrap_err();
        assert_eq!(error.code, "invalid_response");
        assert!(rig.secrets.0.lock().unwrap().is_empty(), "nothing stored for {:?}", error.detail);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_missing_plan_usage_scope_keeps_sign_in_without_inference() {
    let rig = Rig::new().await;
    rig.mock.with(|s| s.scope = "openid profile email offline_access".into());
    let status = rig.login(None).await.unwrap();
    assert_eq!(status["state"], "authenticated_no_inference");
    assert_eq!(status["planUsageGranted"], false);
    assert_eq!(rig.service.stream("r1", "gpt-test-main", "x", &user("hi"), None).await.unwrap_err().code, "permission_denied");
    assert!(rig.mock.with(|s| s.response_bodies.is_empty()));
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_reauthorization_uses_the_saved_client_and_rejects_another() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    let key = rig.key();
    let id_token = rig.credential(&key).id_token;
    rig.browser.set(Callback::Approve { client_id: Some("oaiapp_other".into()), state: None });
    assert_eq!(rig.login(Some(&key)).await.unwrap_err().code, "account_mismatch");
    let authorize = rig.mock.with(|s| s.authorize.last().unwrap().clone());
    assert_eq!(authorize["client_id"], "oaiapp_test1");
    assert!(!authorize.contains_key("agent_name_hint"));
    assert_eq!(authorize["id_token_hint"], id_token);
    assert_eq!(rig.mock.with(|s| s.authorize[0]["ext_agent_host_id"].clone()), authorize["ext_agent_host_id"], "same host id");
    // A reauthorization callback that omits client_id keeps the saved one.
    rig.browser.set(Callback::Approve { client_id: None, state: None });
    assert_eq!(rig.login(Some(&key)).await.unwrap()["state"], "connected");
    assert_eq!(rig.service.status()["accounts"].as_array().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_switching_to_an_account_with_another_sub_is_rejected() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    let a = rig.key();
    let before = rig.credential(&a).access_token;
    rig.mock.with(|s| s.sub = "user-B".into());
    assert_eq!(rig.login(Some(&a)).await.unwrap_err().code, "account_mismatch");
    assert_eq!(rig.credential(&a).access_token, before, "the stored registration is not replaced");

    // A second registration is its own account; switching between the two never mixes them.
    rig.mock.with(|s| s.client_id = "oaiapp_test2".into());
    rig.browser.set(Callback::Approve { client_id: Some("oaiapp_test2".into()), state: None });
    rig.mock.with(|s| s.email = "a@example.test".into());
    rig.login(None).await.unwrap();
    let b = rig.key();
    assert_ne!(a, b);
    assert_eq!(rig.credential(&b).client_id, "oaiapp_test2");
    assert_eq!(rig.credential(&a).client_id, "oaiapp_test1");
    let status = rig.service.switch_account(&a).await.unwrap();
    assert_eq!(status["account"]["key"], a.as_str());
    assert_eq!(status["accounts"].as_array().unwrap().len(), 2);
}

// ── tokens ──────────────────────────────────────────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread")]
async fn mocked_expiring_token_is_refreshed_and_rotated() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    let key = rig.key();
    rig.expire_soon(&key, now_unix() + 30);
    rig.service.stream("r1", "gpt-test-main", "Be brief.", &user("hi"), None).await.unwrap();
    let refresh = rig.mock.with(|s| s.token_forms.last().unwrap().clone());
    assert_eq!(refresh["grant_type"], "refresh_token");
    assert_eq!(refresh["client_id"], "oaiapp_test1");
    assert_eq!(refresh["refresh_token"], "rt-1");
    assert_eq!(refresh["resource"], "https://api.openai.com/v1");
    assert!(!refresh.contains_key("scope"));
    let credential = rig.credential(&key);
    assert_eq!((credential.access_token.as_str(), credential.refresh_token.as_str()), ("at-2", "rt-2"));
    assert!(credential.expires_at > now_unix() + 3000);
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_concurrent_requests_share_one_refresh() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    let key = rig.key();
    rig.expire_soon(&key, now_unix() - 1);
    rig.mock.with(|s| s.refresh_delay_ms = 150);
    let tasks: Vec<_> = (0..8).map(|_| {
        let service = rig.service.clone();
        let key = key.clone();
        tokio::spawn(async move { service.access_token(&key, None).await })
    }).collect();
    for task in tasks {
        assert_eq!(task.await.unwrap().unwrap(), "at-2");
    }
    assert_eq!(rig.mock.with(|s| s.refresh_count), 1, "exactly one network refresh");
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_reused_refresh_token_requires_reauthorization() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    let key = rig.key();
    rig.expire_soon(&key, now_unix() - 1);
    rig.mock.with(|s| s.refresh_error = Some((400, json!({ "error": "refresh_token_reused" }))));
    assert_eq!(rig.service.access_token(&key, None).await.unwrap_err().code, "reauthorization_required");
    assert_eq!(rig.service.status()["state"], "reauthorization_required");
    let credential = rig.credential(&key);
    assert!(credential.access_token.is_empty() && credential.refresh_token.is_empty());
    assert!(!credential.id_token.is_empty(), "kept as id_token_hint");
    assert_eq!(credential.client_id, "oaiapp_test1", "client mapping kept");
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_temporary_refresh_failure_keeps_credentials() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    let key = rig.key();
    rig.mock.with(|s| s.refresh_error = Some((503, json!({ "error": "temporarily_unavailable" }))));
    rig.expire_soon(&key, now_unix() + 30);
    assert_eq!(rig.service.access_token(&key, None).await.unwrap(), "at-1", "still valid: used as is");
    rig.expire_soon(&key, now_unix() - 1);
    assert_eq!(rig.service.access_token(&key, None).await.unwrap_err().code, "provider_unavailable");
    assert_eq!(rig.credential(&key).refresh_token, "rt-1");
    assert_eq!(rig.mock.with(|s| s.refresh_count), 4, "retried with backoff");
    assert_ne!(rig.service.status()["state"], "reauthorization_required");
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_401_refreshes_once_and_retries_before_any_output() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    rig.mock.with(|s| s.access = "rotated-server-side".into());
    let result = rig.service.stream("r1", "gpt-test-main", "Be brief.", &user("hi"), None).await.unwrap();
    assert_eq!(result.text, "ready");
    assert_eq!(rig.mock.with(|s| (s.unauthorized_requests, s.refresh_count)), (1, 1));
}

// ── disconnect and restart ──────────────────────────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread")]
async fn mocked_disconnect_revokes_then_clears_tokens() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    let key = rig.key();
    let (revoked, status) = rig.service.disconnect(None).await.unwrap();
    assert!(revoked);
    assert_eq!(status["state"], "not_connected");
    let form = rig.mock.with(|s| s.revoke_forms[0].clone());
    assert_eq!((form["token"].as_str(), form["token_type_hint"].as_str(), form["client_id"].as_str()), ("rt-1", "refresh_token", "oaiapp_test1"));
    let credential = rig.credential(&key);
    assert!(credential.refresh_token.is_empty() && credential.access_token.is_empty());
    assert_eq!(status["accounts"][0]["key"], key.as_str(), "the registration is kept");
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_unconfirmed_revocation_still_clears_tokens() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    let key = rig.key();
    rig.mock.with(|s| s.revoke_status = 500);
    let (revoked, status) = rig.service.disconnect(Some(key.clone())).await.unwrap();
    assert!(!revoked);
    assert!(status["detail"].as_str().unwrap().contains("unconfirmed"));
    assert!(rig.credential(&key).refresh_token.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_restart_reloads_index_and_keychain() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    let key = rig.key();
    let host = rig.mock.with(|s| s.authorize[0]["ext_agent_host_id"].clone());
    let restarted = Service::new(settings(&rig.mock), rig.dir.clone(), rig.secrets.clone(), rig.events.clone(), rig.browser.clone()).unwrap();
    let status = restarted.status();
    assert_eq!(status["state"], "connected");
    assert_eq!(status["account"]["key"], key.as_str());
    assert_eq!(status["selectedModel"], "gpt-test-main");
    assert!(status["verifiedAt"].is_string());
    let index: Value = serde_json::from_str(&std::fs::read_to_string(rig.dir.join("chatgpt-accounts.json")).unwrap()).unwrap();
    assert_eq!(index["hostId"], host.as_str(), "the host id is stable across restarts");
    // Keychain entry gone (for example removed by the user): reauthorization, never a silent new registration.
    rig.secrets.delete(&key).unwrap();
    let restarted = Service::new(settings(&rig.mock), rig.dir.clone(), rig.secrets.clone(), rig.events.clone(), rig.browser.clone()).unwrap();
    assert_eq!(restarted.status()["state"], "reauthorization_required");
}

// ── models and responses ────────────────────────────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread")]
async fn mocked_model_discovery_lists_only_visible_models_in_order() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    let models = rig.service.list_models().await.unwrap();
    let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids, ["gpt-test-main", "gpt-test-mini"]);
    assert_eq!(models[1].display_name, "GPT Test Mini");
    assert_eq!(rig.service.select_model("gpt-hidden").await.unwrap_err().code, "unsupported_capability");
    assert_eq!(rig.service.select_model("gpt-test-mini").await.unwrap()["selectedModel"], "gpt-test-mini");
    let index = std::fs::read_to_string(rig.dir.join("chatgpt-accounts.json")).unwrap();
    assert!(index.contains("\"selectedModel\": \"gpt-test-mini\""));
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_stream_emits_deltas_and_succeeds_only_on_completed() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    rig.mock.with(|s| s.plans.push_back(sse(&[json!({ "type": "response.created" }), delta("Hel"), delta("lo"), delta("!"), completed()])));
    let history = vec![
        Message { role: "user".into(), content: "Say hello".into() },
        Message { role: "assistant".into(), content: "Hi".into() },
        Message { role: "user".into(), content: "Again".into() },
    ];
    let result = rig.service.stream("req-42", "gpt-test-mini", "Be brief.", &history, None).await.unwrap();
    assert_eq!(result.text, "Hello!");
    assert_eq!(result.request_id.as_deref(), Some("req_stream"));
    assert_eq!(result.usage.unwrap().output_tokens, Some(3));
    let deltas: Vec<Value> = rig.events.0.lock().unwrap().iter().filter(|(e, _)| e == DELTA_EVENT).map(|(_, p)| p.clone()).collect();
    let mine: Vec<&Value> = deltas.iter().filter(|d| d["requestId"] == "req-42").collect();
    assert_eq!(mine.iter().map(|d| d["delta"].as_str().unwrap()).collect::<String>(), "Hello!");
    let body = rig.mock.with(|s| s.response_bodies.last().unwrap().clone());
    assert_eq!(body["model"], "gpt-test-mini");
    assert_eq!(body["instructions"], "Be brief.");
    assert_eq!(body["input"].as_array().unwrap().len(), 3);
    assert_eq!((body["store"].clone(), body["stream"].clone()), (json!(false), json!(true)));
    for forbidden in ["temperature", "max_output_tokens", "metadata", "previous_response_id", "user", "top_p", "truncation"] {
        assert!(body.get(forbidden).is_none(), "{forbidden}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_usage_limit_mid_stream_fails_and_sets_the_state() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    rig.mock.with(|s| s.plans.push_back(sse(&[delta("par"), json!({ "type": "response.failed", "response": { "error": { "code": "subscription_sharing_usage_limit_exceeded", "message": "limit" } } })])));
    let error = rig.service.stream("r1", "gpt-test-main", "x", &user("hi"), None).await.unwrap_err();
    assert_eq!(error.code, "usage_limit");
    assert_eq!(error.request_id.as_deref(), Some("req_stream"));
    assert_eq!(rig.service.status()["state"], "usage_limit_reached");
    // The next successful answer clears it.
    rig.service.stream("r2", "gpt-test-main", "x", &user("hi"), None).await.unwrap();
    assert_eq!(rig.service.status()["state"], "connected");
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_incomplete_and_premature_eof_are_failures() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    rig.mock.with(|s| s.plans.push_back(sse(&[delta("half"), json!({ "type": "response.incomplete", "response": { "incomplete_details": { "reason": "max_output_tokens" } } })])));
    let error = rig.service.stream("r1", "gpt-test-main", "x", &user("hi"), None).await.unwrap_err();
    assert_eq!((error.code, error.detail.as_deref()), ("incomplete", Some("max_output_tokens")));
    rig.mock.with(|s| s.plans.push_back(sse(&[delta("half")])));
    let error = rig.service.stream("r2", "gpt-test-main", "x", &user("hi"), None).await.unwrap_err();
    assert_eq!(error.code, "incomplete");
    assert!(error.detail.unwrap().contains("response.completed"));
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_http_errors_map_to_contract_codes_with_request_id() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    rig.mock.with(|s| {
        s.plans.push_back(Plan::Status(403, json!({ "error": { "code": "subscription_sharing_user_not_eligible", "message": "plan" } })));
        s.plans.push_back(Plan::Status(400, json!({ "error": { "code": "subscription_sharing_unsupported_capability", "param": "tools" } })));
        s.plans.push_back(Plan::Status(503, json!({ "detail": "unavailable" })));
    });
    let error = rig.service.stream("r1", "gpt-test-main", "x", &user("hi"), None).await.unwrap_err();
    assert_eq!((error.code, error.request_id.as_deref()), ("not_eligible", Some("req_err")));
    let error = rig.service.stream("r2", "gpt-test-main", "x", &user("hi"), None).await.unwrap_err();
    assert_eq!(error.code, "unsupported_capability");
    assert!(error.detail.unwrap().contains("tools"));
    assert_eq!(rig.service.stream("r3", "gpt-test-main", "x", &user("hi"), None).await.unwrap_err().code, "provider_unavailable");
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_stream_can_be_cancelled_and_times_out() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    rig.mock.with(|s| s.plans.push_back(Plan::Sse(vec![(0, format!("data: {}\n\n", delta("a"))), (3000, format!("data: {}\n\n", completed()))])));
    let service = rig.service.clone();
    let task = tokio::spawn(async move { service.stream("slow", "gpt-test-main", "x", &user("hi"), None).await });
    tokio::time::sleep(Duration::from_millis(200)).await;
    rig.service.cancel_stream("slow");
    assert_eq!(task.await.unwrap().unwrap_err().code, "cancelled");
    rig.mock.with(|s| s.plans.push_back(Plan::Sse(vec![(3000, format!("data: {}\n\n", completed()))])));
    let error = rig.service.stream("late", "gpt-test-main", "x", &user("hi"), Some(Duration::from_millis(200))).await.unwrap_err();
    assert_eq!(error.code, "timeout");
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_network_failure_is_reported_and_keeps_the_account() {
    let mock = Mock::start().await;
    let closed = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dead = format!("http://{}/v1", closed.local_addr().unwrap());
    drop(closed);
    let rig = Rig::with_settings(mock, |s| Settings { verify_after_login: false, ..s }).await;
    rig.login(None).await.unwrap();
    let service = Service::new(Settings { endpoints: Endpoints { api_base: dead, ..rig.mock.endpoints() }, ..settings(&rig.mock) }, rig.dir.clone(), rig.secrets.clone(), rig.events.clone(), rig.browser.clone()).unwrap();
    assert_eq!(service.stream("r1", "gpt-test-main", "x", &user("hi"), None).await.unwrap_err().code, "network");
    assert_eq!(service.list_models().await.unwrap_err().code, "network");
    assert!(!rig.credential(&rig.key()).refresh_token.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_test_without_completed_does_not_connect() {
    let rig = Rig::new().await;
    rig.mock.with(|s| s.plans.push_back(sse(&[delta("ready")])));
    let status = rig.login(None).await.unwrap();
    assert_eq!(status["state"], "failed");
    assert_eq!(status["errorCode"], "incomplete");
    assert!(status.get("verifiedAt").is_none());
    let status = rig.service.test("gpt-test-main").await;
    assert_eq!(status["state"], "connected");
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_sensitive_prompts_never_leave_the_device() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    let sent = rig.mock.with(|s| s.response_bodies.len());
    for (instructions, text) in [("Be brief.", "My card is 4111 1111 1111 1111"), ("Be brief.", "password: hunter2"), ("Use Bearer abc.def", "hi")] {
        let error = rig.service.stream("r1", "gpt-test-main", instructions, &user(text), None).await.unwrap_err();
        assert_eq!((error.code, error.detail.as_deref()), ("consent_required", Some("sensitive_content")));
    }
    assert_eq!(rig.mock.with(|s| s.response_bodies.len()), sent, "no request was made");
}

/// MOCKED keychain that can refuse writes.
#[derive(Default)]
struct FlakySecrets {
    inner: MemorySecrets,
    refuse: std::sync::atomic::AtomicBool,
}
impl SecretStore for FlakySecrets {
    fn get(&self, account: &str) -> Result<Option<String>, AiError> {
        self.inner.get(account)
    }
    fn set(&self, account: &str, value: &str) -> Result<(), AiError> {
        if self.refuse.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(AiError::detail("unknown", "keychain write failed"));
        }
        self.inner.set(account, value)
    }
    fn delete(&self, account: &str) -> Result<(), AiError> {
        self.inner.delete(account)
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_rotated_refresh_token_survives_a_failing_keychain() {
    let mock = Mock::start().await;
    let secrets = Arc::new(FlakySecrets::default());
    let browser = TestBrowser::new(&mock);
    let events = Arc::new(Recorder::default());
    let dir = temp_dir();
    let service = Arc::new(Service::new(settings(&mock), dir.clone(), secrets.clone(), events, browser).unwrap());
    let (_, handle) = service.begin_login(None).await.unwrap();
    handle.await.unwrap().unwrap();
    let key = service.status()["account"]["key"].as_str().unwrap().to_string();
    let mut stored = store::load_credential(&secrets.inner, &key).unwrap().unwrap();
    stored.expires_at = now_unix() - 1;
    store::save_credential(&secrets.inner, &key, &stored).unwrap();

    secrets.refuse.store(true, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(service.access_token(&key, None).await.unwrap(), "at-2");
    assert_eq!(store::load_credential(&secrets.inner, &key).unwrap().unwrap().refresh_token, "rt-1", "the write failed");
    // The next refresh must use the rotated rt-2 (the mock answers refresh_token_reused to rt-1).
    assert_eq!(service.access_token(&key, Some("at-2")).await.unwrap(), "at-3");
    assert_eq!(mock.with(|s| s.token_forms.last().unwrap()["refresh_token"].clone()), "rt-2");
    assert_ne!(service.status()["state"], "reauthorization_required");
    // Once the Keychain works again, the held credential is written.
    secrets.refuse.store(false, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(service.access_token(&key, None).await.unwrap(), "at-3");
    assert_eq!(store::load_credential(&secrets.inner, &key).unwrap().unwrap().refresh_token, "rt-3");
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_stream_request_ids_are_validated_and_unique() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    for bad in ["", "has space", "slash/", &"x".repeat(129)] {
        assert_eq!(rig.service.stream(bad, "gpt-test-main", "x", &user("hi"), None).await.unwrap_err().detail.as_deref(), Some("invalid request id"), "{bad:?}");
    }
    rig.mock.with(|s| s.plans.push_back(Plan::Sse(vec![(0, format!("data: {}\n\n", delta("a"))), (1500, format!("data: {}\n\n", completed()))])));
    let service = rig.service.clone();
    let first = tokio::spawn(async move { service.stream("same-id", "gpt-test-main", "x", &user("hi"), None).await });
    tokio::time::sleep(Duration::from_millis(200)).await;
    let duplicate = rig.service.stream("same-id", "gpt-test-main", "x", &user("hi"), None).await.unwrap_err();
    assert_eq!(duplicate.detail.as_deref(), Some("request id already in use"));
    // The duplicate did not take over or remove the first stream's cancel handle.
    rig.service.cancel_stream("same-id");
    assert_eq!(first.await.unwrap().unwrap_err().code, "cancelled");
}

#[test]
fn stream_timeouts_are_clamped() {
    use super::service::clamp_timeout;
    assert_eq!(clamp_timeout(Duration::from_millis(0)), Duration::from_secs(1));
    assert_eq!(clamp_timeout(Duration::from_secs(u64::MAX)), Duration::from_secs(600));
    assert_eq!(clamp_timeout(Duration::from_secs(30)), Duration::from_secs(30));
}

#[tokio::test(flavor = "multi_thread")]
async fn mocked_oversized_answers_and_error_bodies_are_refused() {
    let rig = Rig::new().await;
    rig.login(None).await.unwrap();
    let big = "y".repeat(600 * 1024);
    rig.mock.with(|s| s.plans.push_back(sse(&[delta(&big), delta(&big), completed()])));
    let error = rig.service.stream("big", "gpt-test-main", "x", &user("hi"), None).await.unwrap_err();
    assert_eq!(error.code, "invalid_response");
    rig.mock.with(|s| s.plans.push_back(Plan::Status(500, json!({ "detail": "z".repeat(100 * 1024) }))));
    assert_eq!(rig.service.stream("err", "gpt-test-main", "x", &user("hi"), None).await.unwrap_err().code, "invalid_response");
}
