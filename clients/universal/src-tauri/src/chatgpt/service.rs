//! The ChatGPT connection state machine behind the chatgpt_* commands.
//!
//! One `Service` per app process. It owns the pending sign-in (at most one), the per-account refresh
//! locks (refreshes are serialized and rotate the refresh token), running streams (cancellable), and
//! the status the WebView sees. Tokens stay inside: nothing returned or emitted contains one.
use super::api::{self, Event, Message, Model, StreamResult};
use super::config::{Settings, DYNAMIC_CLIENT_ID, PLAN_USAGE_SCOPE};
use super::crypto::{self, now_unix};
use super::error::AiError;
use super::idtoken;
use super::oauth::{self, Attempt, AuthorizeRequest, TokenError};
use super::store::{self, AccountMeta, Credential, Index, SecretStore};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::sync::Notify;

pub const STATUS_EVENT: &str = "chatgpt://status";
pub const DELTA_EVENT: &str = "chatgpt://delta";

/// Where status and delta events go (the WebView in the app, a recorder in tests).
pub trait EventSink: Send + Sync {
    fn emit(&self, event: &str, payload: Value);
}

/// Opens the authorize URL in the system browser. Must never log the URL.
pub trait Browser: Send + Sync {
    fn open(&self, url: &str) -> Result<(), AiError>;
}

struct Pending {
    id: u64,
    cancel: Arc<Notify>,
    previous: (String, Option<&'static str>),
}

struct Inner {
    index: Index,
    state: String,
    error_code: Option<&'static str>,
    detail: Option<String>,
    pending: Option<Pending>,
    models: Vec<Model>,
    next_attempt: u64,
}

pub struct Service {
    settings: Settings,
    dir: PathBuf,
    secrets: Arc<dyn SecretStore>,
    events: Arc<dyn EventSink>,
    browser: Arc<dyn Browser>,
    http: reqwest::Client,
    inner: Mutex<Inner>,
    refresh_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    streams: Mutex<HashMap<String, Arc<Notify>>>,
    /// Credentials the Keychain refused to store. Authoritative over the Keychain until a write succeeds.
    unsaved: Mutex<HashMap<String, Credential>>,
}

const KEYCHAIN_ATTEMPTS: usize = 3;

const SYNTHETIC_INSTRUCTIONS: &str = "You are a connection check. Reply with the single word: ready";
const SYNTHETIC_PROMPT: &str = "Connection check. Reply with the single word: ready";

/// Stream deadlines are kept between 1 s and 10 min (a huge timeoutMs must not overflow the clock).
pub fn clamp_timeout(timeout: std::time::Duration) -> std::time::Duration {
    timeout.clamp(std::time::Duration::from_secs(1), std::time::Duration::from_secs(600))
}

/// Request ids from the WebView: 1-128 characters of [A-Za-z0-9._:-].
pub fn valid_request_id(id: &str) -> bool {
    (1..=128).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
}

/// Removes a stream's cancel handle when the stream ends, however it ends.
struct StreamGuard<'a>(&'a Service, String);
impl Drop for StreamGuard<'_> {
    fn drop(&mut self) {
        self.0.streams.lock().unwrap().remove(&self.1);
    }
}

impl Service {
    /// Loads the account index (creating it and the host id on first use) and restores the active
    /// account's last settled state. An account whose Keychain record has no tokens needs reauthorization.
    pub fn new(settings: Settings, dir: PathBuf, secrets: Arc<dyn SecretStore>, events: Arc<dyn EventSink>, browser: Arc<dyn Browser>) -> Result<Self, AiError> {
        let index = Index::load_or_create(&dir)?;
        let http = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| AiError::detail("unknown", "HTTP client unavailable"))?;
        let mut state = "not_connected".to_string();
        if let Some(meta) = index.active.as_deref().and_then(|key| index.account(key)) {
            let has_tokens = store::load_credential(secrets.as_ref(), &meta.key).ok().flatten().is_some_and(|c| c.has_tokens());
            state = if has_tokens { meta.state.clone() } else { "reauthorization_required".into() };
        }
        let inner = Inner { index, state, error_code: None, detail: None, pending: None, models: vec![], next_attempt: 1 };
        Ok(Self { settings, dir, secrets, events, browser, http, inner: Mutex::new(inner), refresh_locks: Mutex::default(), streams: Mutex::default(), unsaved: Mutex::default() })
    }

    // ── status ──────────────────────────────────────────────────────────────────────────────────

    fn status_of(inner: &Inner) -> Value {
        let active = inner.index.active.as_deref().and_then(|key| inner.index.account(key));
        let mut status = json!({
            "supported": true,
            "state": inner.state,
            "planUsageGranted": active.is_some_and(|a| a.plan_usage_granted),
            "accounts": inner.index.accounts.iter().map(|a| json!({ "key": a.key, "label": a.label })).collect::<Vec<_>>(),
        });
        if let Some(a) = active {
            status["account"] = json!({ "key": a.key, "label": a.label });
            if let Some(at) = a.verified_at.as_ref().filter(|_| a.verified_model.is_some() && a.verified_model == inner.index.selected_model) {
                status["verifiedAt"] = json!(at);
            }
        }
        if !inner.models.is_empty() {
            status["models"] = serde_json::to_value(&inner.models).unwrap();
        }
        if let Some(model) = &inner.index.selected_model {
            status["selectedModel"] = json!(model);
        }
        if let Some(code) = inner.error_code {
            status["errorCode"] = json!(code);
        }
        if let Some(detail) = &inner.detail {
            status["detail"] = json!(detail);
        }
        status
    }

    pub fn destination(&self) -> &str { &self.settings.endpoints.api_base }

    pub fn status(&self) -> Value {
        Self::status_of(&self.inner.lock().unwrap())
    }

    fn emit_status(&self) -> Value {
        let status = self.status();
        self.events.emit(STATUS_EVENT, status.clone());
        status
    }

    /// Sets the visible state and emits it. Settled states are also remembered for `key`'s account.
    fn transition(&self, key: Option<&str>, state: &str, error: Option<&AiError>) -> Value {
        {
            let mut inner = self.inner.lock().unwrap();
            let is_active = key.is_none() || inner.index.active.as_deref() == key;
            if let Some(key) = key {
                let settled = !matches!(state, "connecting" | "waiting_for_authorization" | "testing" | "failed");
                if let Some(meta) = inner.index.account_mut(key) {
                    if settled && meta.state != state {
                        meta.state = state.to_string();
                        if state != "connected" && state != "usage_limit_reached" {
                            meta.verified_at = None;
                        }
                        let index = inner.index.clone();
                        let _ = index.save(&self.dir);
                    }
                }
            }
            if is_active {
                inner.state = state.to_string();
                inner.error_code = error.map(|e| e.code);
                inner.detail = error.and_then(|e| e.detail.clone());
            }
        }
        self.emit_status()
    }

    fn active_key(&self) -> Result<String, AiError> {
        self.inner.lock().unwrap().index.active.clone().ok_or_else(|| AiError::detail("reauthorization_required", "no ChatGPT account is signed in"))
    }

    fn meta(&self, key: &str) -> Option<AccountMeta> {
        self.inner.lock().unwrap().index.account(key).cloned()
    }

    fn save_index(&self, change: impl FnOnce(&mut Index)) -> Result<(), AiError> {
        let mut inner = self.inner.lock().unwrap();
        let mut updated = inner.index.clone();
        change(&mut updated);
        updated.save(&self.dir)?;
        inner.index = updated;
        Ok(())
    }

    // ── sign-in ─────────────────────────────────────────────────────────────────────────────────

    /// Starts a sign-in and returns at once (with the waiting status) plus the task that finishes it.
    /// `account_key` = reauthorize that registration (its client_id, id_token_hint, same sub required);
    /// None = register a new account with dynamic_agent_client.
    pub async fn begin_login(self: &Arc<Self>, account_key: Option<String>) -> Result<(Value, tokio::task::JoinHandle<Result<Value, AiError>>), AiError> {
        let reauth = match &account_key {
            Some(key) => {
                let meta = self.meta(key).ok_or_else(|| AiError::detail("account_mismatch", "unknown account"))?;
                let hint = self.credential(key)?.map(|c| c.id_token).filter(|t| !t.is_empty());
                Some((meta, hint))
            }
            None => None,
        };
        // The listener exists before the browser opens, so the callback can never be missed.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.map_err(|_| AiError::detail("network", "no loopback port for the sign-in callback"))?;
        let port = listener.local_addr().map_err(|_| AiError::detail("network", "no loopback port"))?.port();
        let attempt = Attempt::new(port);
        let (id, cancel, host_id) = {
            let mut inner = self.inner.lock().unwrap();
            if inner.pending.is_some() {
                return Err(AiError::new("login_in_progress"));
            }
            let id = inner.next_attempt;
            inner.next_attempt += 1;
            let cancel = Arc::new(Notify::new());
            let previous = (inner.state.clone(), inner.error_code);
            inner.pending = Some(Pending { id, cancel: cancel.clone(), previous });
            (id, cancel, inner.index.host_id.clone())
        };
        let client_id = reauth.as_ref().map_or(DYNAMIC_CLIENT_ID.to_string(), |(meta, _)| meta.client_id.clone());
        let url = oauth::authorize_url(&self.settings.endpoints, &attempt, &AuthorizeRequest {
            client_id: &client_id,
            host_id: &host_id,
            id_token_hint: reauth.as_ref().and_then(|(_, hint)| hint.as_deref()),
            login_hint: None,
        });
        let opened = url.and_then(|url| self.browser.open(&url));
        if let Err(error) = opened {
            self.clear_pending(id);
            return Err(error);
        }
        let status = self.transition(None, "waiting_for_authorization", None);
        let service = self.clone();
        let expected = reauth.map(|(meta, _)| meta);
        let handle = tokio::spawn(async move {
            let result = service.run_login(id, listener, attempt, cancel, expected).await;
            service.finish_login(id, result).await
        });
        Ok((status, handle))
    }

    fn clear_pending(&self, id: u64) -> Option<Pending> {
        let mut inner = self.inner.lock().unwrap();
        if inner.pending.as_ref().is_some_and(|p| p.id == id) {
            inner.pending.take()
        } else {
            None
        }
    }

    fn still_pending(&self, id: u64) -> bool {
        self.inner.lock().unwrap().pending.as_ref().is_some_and(|p| p.id == id)
    }

    pub fn cancel_login(&self) -> Value {
        let pending = self.inner.lock().unwrap().pending.take();
        match pending {
            Some(pending) => {
                pending.cancel.notify_one();
                let mut inner = self.inner.lock().unwrap();
                inner.state = pending.previous.0;
                inner.error_code = pending.previous.1;
                inner.detail = None;
                drop(inner);
                self.emit_status()
            }
            None => self.status(),
        }
    }

    async fn run_login(&self, id: u64, listener: tokio::net::TcpListener, attempt: Attempt, cancel: Arc<Notify>, expected: Option<AccountMeta>) -> Result<String, AiError> {
        // Requests without this attempt's state (or for another Host or path) are answered and ignored:
        // only the real callback, the user's cancel or the timeout ends the attempt.
        let rejected = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let params = tokio::select! {
            result = oauth::wait_callback(&listener, &attempt.state, rejected.clone()) => result?,
            _ = cancel.notified() => return Err(AiError::new("cancelled")),
            _ = tokio::time::sleep(self.settings.login_timeout) => {
                let ignored = rejected.load(std::sync::atomic::Ordering::SeqCst);
                return Err(match ignored {
                    0 => AiError::detail("timeout", "no answer from the browser sign-in"),
                    n => AiError::detail("timeout", format!("no valid answer from the browser sign-in ({n} unexpected requests ignored)")),
                });
            }
        };
        drop(listener);
        if let Some(error) = params.get("error") {
            if error == "access_denied" {
                return Err(AiError::new("access_denied"));
            }
            let safe: String = error.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(60).collect();
            return Err(AiError::detail("unknown", format!("authorization error {safe}")));
        }
        let code = params.get("code").filter(|c| !c.is_empty()).ok_or_else(|| AiError::detail("invalid_response", "no authorization code"))?;
        let returned = params.get("client_id").filter(|c| !c.is_empty());
        let client_id = match &expected {
            None => match returned {
                Some(issued) if issued != DYNAMIC_CLIENT_ID => issued.clone(),
                _ => return Err(AiError::detail("registration_incomplete", "the callback carried no issued client_id")),
            },
            Some(meta) => match returned {
                Some(other) if *other != meta.client_id => return Err(AiError::detail("account_mismatch", "a different client registration answered")),
                _ => meta.client_id.clone(),
            },
        };
        let tokens = oauth::exchange_code(&self.http, &self.settings.endpoints, &client_id, code, &attempt).await.map_err(|error| match error {
            TokenError::Terminal(code) => AiError::detail("reauthorization_required", format!("code exchange: {code}")),
            TokenError::InvalidClient => AiError::detail("unknown", "invalid_client"),
            TokenError::Transient(error) => error,
            TokenError::Other(detail) => AiError::detail("invalid_response", format!("code exchange: {detail}")),
        })?;
        let id_token = tokens.id_token.clone().ok_or_else(|| AiError::detail("invalid_response", "no ID token"))?;
        let jwks = oauth::fetch_jwks(&self.http, &self.settings.endpoints).await?;
        let identity = idtoken::validate(&id_token, &jwks, &self.settings.endpoints.issuer, &client_id, Some(&attempt.nonce), now_unix())?;
        if let Some(meta) = &expected {
            if identity.sub != meta.sub {
                return Err(AiError::detail("account_mismatch", "a different ChatGPT account signed in"));
            }
        }
        let scope = tokens.scope.clone().unwrap_or_default();
        let scopes: Vec<String> = scope.split([' ', '+']).filter(|s| !s.is_empty()).map(str::to_owned).collect();
        let plan_usage = scopes.iter().any(|s| s == PLAN_USAGE_SCOPE);
        if !self.still_pending(id) {
            return Err(AiError::new("cancelled"));
        }
        let key = store::account_key(&client_id, &identity.sub);
        let host_id = self.inner.lock().unwrap().index.host_id.clone();
        let refresh_lock = self.refresh_lock(&key);
        let _guard = refresh_lock.lock().await;
        if !self.still_pending(id) {
            return Err(AiError::new("cancelled"));
        }
        let credential = Credential {
            email: identity.email.clone(),
            issuer: self.settings.endpoints.issuer.clone(),
            subject: identity.sub.clone(),
            client_id: client_id.clone(),
            ext_agent_host_id: host_id.clone(),
            id_token,
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token.unwrap_or_default(),
            token_type: tokens.token_type.unwrap_or_else(|| "Bearer".into()),
            expires_at: now_unix() + tokens.expires_in.unwrap_or(3600),
            scopes,
            saved_at: now_unix(),
        };
        self.persist(&key, &credential);
        let state = if plan_usage { "testing" } else { "authenticated_no_inference" };
        let meta = AccountMeta {
            key: key.clone(),
            client_id,
            sub: identity.sub.clone(),
            label: identity.label(),
            host_id,
            plan_usage_granted: plan_usage,
            state: if plan_usage { "not_connected".into() } else { state.into() },
            verified_at: None,
            verified_model: None,
        };
        self.save_index(|index| {
            index.upsert(meta);
            index.active = Some(key.clone());
        })?;
        self.inner.lock().unwrap().models.clear();
        Ok(key)
    }

    async fn finish_login(self: &Arc<Self>, id: u64, result: Result<String, AiError>) -> Result<Value, AiError> {
        let pending = self.clear_pending(id);
        match result {
            Ok(key) => {
                let plan = self.meta(&key).is_some_and(|m| m.plan_usage_granted);
                if !plan {
                    return Ok(self.transition(Some(&key), "authenticated_no_inference", None));
                }
                #[cfg(not(test))]
                return Ok(self.transition(Some(&key), "authenticated_no_inference", None));
                #[cfg(test)]
                {
                    if !self.settings.verify_after_login {
                        return Ok(self.transition(Some(&key), "authenticated_no_inference", None));
                    }
                    // Connected only after a real inference test.
                    let model = match self.list_models().await {
                        Ok(models) => {
                            let selected = self.inner.lock().unwrap().index.selected_model.clone();
                            selected.filter(|m| models.iter().any(|x| &x.id == m)).or_else(|| models.first().map(|m| m.id.clone()))
                        }
                        Err(error) => return Ok(self.settle_error(&key, &error)),
                    };
                    match model {
                        Some(model) => Ok(self.test(&model).await),
                        None => Ok(self.transition(Some(&key), "failed", Some(&AiError::detail("not_eligible", "no models are listed for this account")))),
                    }
                }
            }
            Err(error) => {
                if pending.is_none() {
                    // Cancelled by chatgpt_cancel_login: that already restored the status.
                    return Err(error);
                }
                if error.code == "cancelled" {
                    let previous = pending.unwrap().previous;
                    let mut inner = self.inner.lock().unwrap();
                    inner.state = previous.0;
                    inner.error_code = previous.1;
                    drop(inner);
                    self.emit_status();
                } else {
                    self.transition(None, "failed", Some(&error));
                }
                Err(error)
            }
        }
    }

    // ── credentials ─────────────────────────────────────────────────────────────────────────────

    /// The current credential record: an unsaved one in memory wins over the Keychain.
    fn credential(&self, key: &str) -> Result<Option<Credential>, AiError> {
        if let Some(credential) = self.unsaved.lock().unwrap().get(key) {
            return Ok(Some(credential.clone()));
        }
        store::load_credential(self.secrets.as_ref(), key)
    }

    /// Writes the whole record to the Keychain (retrying). Returns false if it is held in memory instead.
    fn persist(&self, key: &str, credential: &Credential) -> bool {
        for _ in 0..KEYCHAIN_ATTEMPTS {
            if store::save_credential(self.secrets.as_ref(), key, credential).is_ok() {
                self.unsaved.lock().unwrap().remove(key);
                return true;
            }
        }
        self.unsaved.lock().unwrap().insert(key.to_string(), credential.clone());
        false
    }

    // ── tokens ──────────────────────────────────────────────────────────────────────────────────

    fn refresh_lock(&self, key: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.refresh_locks.lock().unwrap().entry(key.to_string()).or_default().clone()
    }

    fn require_reauth(&self, key: &str, detail: &str) -> AiError {
        let error = AiError::detail("reauthorization_required", detail.to_string());
        self.transition(Some(key), "reauthorization_required", Some(&error));
        error
    }

    /// A usable access token for `key`. Refreshes (serialized per account, rotating the refresh
    /// token) when it expires within the refresh skew, or when `rejected` is the token the API just
    /// refused with 401. Terminal refresh errors clear the tokens; temporary ones keep them.
    pub async fn access_token(&self, key: &str, rejected: Option<&str>) -> Result<String, AiError> {
        let lock = self.refresh_lock(key);
        let _guard = lock.lock().await;
        let held = self.unsaved.lock().unwrap().get(key).cloned();
        if let Some(held) = held {
            self.persist(key, &held);
        }
        let credential = self.credential(key)?.filter(|c| c.has_tokens());
        let Some(mut credential) = credential else { return Err(self.require_reauth(key, "signed out")) };
        let skew = self.settings.refresh_skew.as_secs() as i64;
        let replaced = rejected.is_some_and(|bad| bad != credential.access_token);
        if !credential.access_token.is_empty() && (replaced || (rejected.is_none() && credential.expires_at - skew > now_unix())) {
            return Ok(credential.access_token);
        }
        if credential.refresh_token.is_empty() {
            return Err(self.require_reauth(key, "no refresh token"));
        }
        let mut attempt = 0;
        let tokens = loop {
            match oauth::refresh(&self.http, &self.settings.endpoints, &credential.client_id, &credential.refresh_token).await {
                Ok(tokens) => break tokens,
                Err(TokenError::Terminal(code)) => {
                    credential.access_token.clear();
                    credential.refresh_token.clear();
                    self.persist(key, &credential);
                    return Err(self.require_reauth(key, &format!("refresh: {code}")));
                }
                Err(TokenError::InvalidClient) => return Err(AiError::detail("unknown", "invalid_client")),
                Err(TokenError::Other(detail)) => return Err(AiError::detail("invalid_response", format!("refresh: {detail}"))),
                Err(TokenError::Transient(error)) => {
                    if let Some(wait) = self.settings.refresh_backoff.get(attempt) {
                        attempt += 1;
                        tokio::time::sleep(*wait).await;
                        continue;
                    }
                    if rejected.is_none() && credential.expires_at > now_unix() && !credential.access_token.is_empty() {
                        return Ok(credential.access_token);
                    }
                    return Err(error);
                }
            }
        };
        credential.access_token = tokens.access_token;
        if let Some(rotated) = tokens.refresh_token.filter(|t| !t.is_empty()) {
            credential.refresh_token = rotated;
        }
        credential.expires_at = now_unix() + tokens.expires_in.unwrap_or(3600);
        if let Some(scope) = tokens.scope {
            credential.scopes = scope.split(' ').filter(|s| !s.is_empty()).map(str::to_owned).collect();
        }
        if let Some(id_token) = tokens.id_token {
            // Kept as the next id_token_hint only if it is valid and names the same account.
            if let Ok(jwks) = oauth::fetch_jwks(&self.http, &self.settings.endpoints).await {
                if idtoken::validate(&id_token, &jwks, &credential.issuer, &credential.client_id, None, now_unix()).is_ok_and(|i| i.sub == credential.subject) {
                    credential.id_token = id_token;
                }
            }
        }
        credential.saved_at = now_unix();
        // Under the refresh lock: if the Keychain refuses the write, the rotated credential stays authoritative
        // in memory (the old refresh token is never used again) and is written on the next access.
        self.persist(key, &credential);
        let plan = credential.scopes.iter().any(|s| s == PLAN_USAGE_SCOPE);
        let _ = self.save_index(|index| {
            if let Some(meta) = index.account_mut(key) {
                meta.plan_usage_granted = plan;
            }
        });
        Ok(credential.access_token)
    }

    /// Sends one authorized request; on 401 refreshes once and retries (nothing was streamed yet).
    async fn authorized(&self, key: &str, build: impl Fn(&str) -> reqwest::RequestBuilder) -> Result<reqwest::Response, AiError> {
        let token = self.access_token(key, None).await?;
        let network = |_| AiError::detail("network", "ChatGPT is unreachable");
        let response = build(&token).send().await.map_err(network)?;
        if response.status().as_u16() != 401 {
            return Ok(response);
        }
        let token = self.access_token(key, Some(&token)).await?;
        build(&token).send().await.map_err(network)
    }

    // ── models ──────────────────────────────────────────────────────────────────────────────────

    pub async fn list_models(&self) -> Result<Vec<Model>, AiError> {
        let key = self.active_key()?;
        let url = format!("{}/models", self.settings.endpoints.api_base);
        let response = self.authorized(&key, |token| self.http.get(&url).bearer_auth(token).header("Accept", "application/json")).await?;
        let mut response = response;
        let request_id = api::request_id(response.headers());
        let status = response.status().as_u16();
        let limit = if (200..300).contains(&status) { api::JSON_BODY_LIMIT } else { api::ERROR_BODY_LIMIT };
        let body = api::read_limited(&mut response, limit, "the model list").await.map_err(|e| e.with_request_id(request_id.clone()))?;
        if !(200..300).contains(&status) {
            let error = api::http_error(status, &body, request_id);
            if error.code == "reauthorization_required" {
                self.transition(Some(&key), "reauthorization_required", Some(&error));
            }
            return Err(error);
        }
        let value: Value = serde_json::from_slice(&body).map_err(|_| AiError::detail("invalid_response", "model list unreadable").with_request_id(request_id))?;
        let models = api::parse_models(&value);
        {
            let mut inner = self.inner.lock().unwrap();
            inner.models = models.clone();
            if inner.index.selected_model.as_ref().is_some_and(|m| !models.iter().any(|x| &x.id == m)) {
                inner.index.selected_model = None;
                let _ = inner.index.save(&self.dir);
            }
        }
        self.emit_status();
        Ok(models)
    }

    pub async fn select_model(&self, model: &str) -> Result<Value, AiError> {
        let known = self.inner.lock().unwrap().models.iter().any(|m| m.id == model);
        if !known && !self.list_models().await?.iter().any(|m| m.id == model) {
            return Err(AiError::detail("unsupported_capability", "this model is not listed for the account"));
        }
        self.save_index(|index| {
            if index.selected_model.as_deref() != Some(model) {
                for registration in &mut index.accounts { registration.verified_at = None; }
            }
            index.selected_model = Some(model.to_string());
        })?;
        Ok(self.emit_status())
    }

    // ── responses ───────────────────────────────────────────────────────────────────────────────

    pub fn cancel_stream(&self, request_id: &str) {
        if let Some(cancel) = self.streams.lock().unwrap().get(request_id) {
            cancel.notify_one();
        }
    }

    fn settle_error(&self, key: &str, error: &AiError) -> Value {
        match error.code {
            "usage_limit" => self.transition(Some(key), "usage_limit_reached", Some(error)),
            "reauthorization_required" => self.transition(Some(key), "reauthorization_required", Some(error)),
            _ => self.transition(Some(key), "failed", Some(error)),
        }
    }

    /// Streams one answer. Succeeds only on `response.completed`; deltas go out as chatgpt://delta.
    pub async fn stream(&self, request_id: &str, model: &str, instructions: &str, input: &[Message], timeout: Option<std::time::Duration>) -> Result<StreamResult, AiError> {
        self.stream_bound(request_id, model, instructions, input, timeout, None).await
    }

    pub async fn stream_bound(&self, request_id: &str, model: &str, instructions: &str, input: &[Message], timeout: Option<std::time::Duration>, revision: Option<&str>) -> Result<StreamResult, AiError> {
        if !valid_request_id(request_id) {
            return Err(AiError::detail("unknown", "invalid request id"));
        }
        // Nothing that looks like an account number or a credential leaves the device.
        if crate::ai_privacy::sensitive(instructions) || input.iter().any(|m| crate::ai_privacy::sensitive(&m.content)) {
            return Err(AiError::detail("consent_required", crate::ai_privacy::SENSITIVE_DETAIL));
        }
        let key = self.active_key()?;
        if let Some(expected) = revision {
            let inner = self.inner.lock().unwrap();
            let verified = inner.index.account(&key).filter(|a| a.verified_model.as_deref() == Some(model)).and_then(|a| a.verified_at.as_deref());
            if inner.index.selected_model.as_deref() != Some(model) || !verified.is_some_and(|at| format!("{key}|{model}|{at}") == expected) {
                return Err(AiError::detail("consent_required", "config_changed"));
            }
        }
        if !self.meta(&key).is_some_and(|m| m.plan_usage_granted) {
            return Err(AiError::detail("permission_denied", "plan usage (chatgpt.tokens.use.direct) was not granted"));
        }
        let cancel = Arc::new(Notify::new());
        {
            let mut streams = self.streams.lock().unwrap();
            if streams.contains_key(request_id) {
                return Err(AiError::detail("unknown", "request id already in use"));
            }
            streams.insert(request_id.to_string(), cancel.clone());
        }
        let _guard = StreamGuard(self, request_id.to_string());
        let deadline = tokio::time::Instant::now() + clamp_timeout(timeout.unwrap_or(self.settings.stream_timeout));
        let result = tokio::select! {
            result = self.stream_inner(&key, request_id, model, instructions, input) => result,
            _ = cancel.notified() => Err(AiError::new("cancelled")),
            _ = tokio::time::sleep_until(deadline) => Err(AiError::detail("timeout", "no complete answer in time")),
        };
        match &result {
            Err(error) if matches!(error.code, "usage_limit" | "reauthorization_required") => {
                self.settle_error(&key, error);
            }
            Ok(_) if self.inner.lock().unwrap().state == "usage_limit_reached" => {
                self.transition(Some(&key), "connected", None);
            }
            _ => {}
        }
        result
    }

    async fn stream_inner(&self, key: &str, request_id: &str, model: &str, instructions: &str, input: &[Message]) -> Result<StreamResult, AiError> {
        let url = format!("{}/responses", self.settings.endpoints.api_base);
        let body = api::responses_body(model, instructions, input);
        let mut response = self.authorized(key, |token| self.http.post(&url).bearer_auth(token).header("Accept", "text/event-stream").json(&body)).await?;
        let provider_request = api::request_id(response.headers());
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            let body = api::read_limited(&mut response, api::ERROR_BODY_LIMIT, "the error response").await.map_err(|e| e.with_request_id(provider_request.clone()))?;
            return Err(api::http_error(status, &body, provider_request));
        }
        let mut parser = api::SseParser::default();
        let mut text = String::new();
        loop {
            let chunk = response.chunk().await.map_err(|_| AiError::detail("network", "the answer stream was interrupted").with_request_id(provider_request.clone()))?;
            let Some(chunk) = chunk else {
                return Err(AiError::detail("incomplete", "the stream ended before response.completed").with_request_id(provider_request));
            };
            for (name, data) in parser.feed(&chunk).map_err(|e| e.with_request_id(provider_request.clone()))? {
                match api::interpret(name.as_deref(), &data) {
                    Event::Delta(delta) => {
                        if text.len() + delta.len() > api::TEXT_LIMIT {
                            return Err(AiError::detail("invalid_response", "the answer exceeds the size limit").with_request_id(provider_request));
                        }
                        if !delta.is_empty() {
                            self.events.emit(DELTA_EVENT, json!({ "requestId": request_id, "delta": delta }));
                            text.push_str(&delta);
                        }
                    }
                    Event::Completed(usage) => return Ok(StreamResult { text, usage, request_id: provider_request }),
                    Event::Failed(error) => return Err(error.with_request_id(provider_request)),
                    Event::Ignored => {}
                }
            }
        }
    }

    /// The connection test: a real minimal inference with a synthetic, non-financial prompt. Only its
    /// success makes the account `connected` (with verifiedAt).
    pub async fn test(&self, model: &str) -> Value {
        let Ok(key) = self.active_key() else {
            return self.transition(None, "not_connected", Some(&AiError::detail("reauthorization_required", "no ChatGPT account is signed in")));
        };
        self.transition(Some(&key), "testing", None);
        let request_id = format!("chatgpt-test-{}", crypto::random_token());
        let input = [Message { role: "user".into(), content: SYNTHETIC_PROMPT.into() }];
        match self.stream(&request_id, model, SYNTHETIC_INSTRUCTIONS, &input, Some(std::time::Duration::from_secs(60))).await {
            Ok(_) => {
                let now = crypto::iso8601(now_unix());
                if let Err(error) = self.save_index(|index| {
                    if let Some(meta) = index.account_mut(&key) {
                        meta.verified_at = Some(now.clone());
                        meta.verified_model = Some(model.to_string());
                        meta.state = "connected".into();
                    }
                    index.selected_model = Some(model.to_string());
                }) {
                    return self.settle_error(&key, &error);
                }
                self.transition(Some(&key), "connected", None)
            }
            Err(error) => self.settle_error(&key, &error),
        }
    }

    // ── accounts ────────────────────────────────────────────────────────────────────────────────

    /// Makes another known registration active. One without tokens is reauthorized in the browser
    /// (its own client_id + id_token_hint; the returning sub must match).
    pub async fn switch_account(self: &Arc<Self>, key: &str) -> Result<Value, AiError> {
        let meta = self.meta(key).ok_or_else(|| AiError::detail("account_mismatch", "unknown account"))?;
        let usable = self.credential(key)?.is_some_and(|c| !c.refresh_token.is_empty());
        if !usable {
            return self.begin_login(Some(key.to_string())).await.map(|(status, _)| status);
        }
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.pending.is_some() {
                return Err(AiError::new("login_in_progress"));
            }
            inner.index.active = Some(key.to_string());
            inner.models.clear();
            let _ = inner.index.save(&self.dir);
        }
        Ok(self.transition(Some(key), &meta.state, None))
    }

    /// Signs one registration out: revokes its refresh token, then clears its tokens locally whether or
    /// not the revocation was confirmed. The client registration (client_id), host id and the last ID
    /// token (as a future id_token_hint) are kept.
    pub async fn disconnect(&self, account_key: Option<String>) -> Result<(bool, Value), AiError> {
        let key = match account_key {
            Some(key) => key,
            None => self.active_key()?,
        };
        if self.meta(&key).is_none() {
            return Err(AiError::detail("account_mismatch", "unknown account"));
        }
        let lock = self.refresh_lock(&key);
        let _guard = lock.lock().await;
        let mut remote_revoked = false;
        if let Some(mut credential) = self.credential(&key)? {
            if !credential.refresh_token.is_empty() {
                remote_revoked = oauth::revoke(&self.http, &self.settings.endpoints, &credential.client_id, &credential.refresh_token).await;
            }
            credential.access_token.clear();
            credential.refresh_token.clear();
            credential.saved_at = now_unix();
            self.persist(&key, &credential);
        }
        let was_active = {
            let mut inner = self.inner.lock().unwrap();
            let active = inner.index.active.as_deref() == Some(key.as_str());
            if let Some(meta) = inner.index.account_mut(&key) {
                meta.state = "not_connected".into();
                meta.verified_at = None;
            }
            if active {
                inner.index.active = None;
                inner.models.clear();
            }
            inner.index.save(&self.dir)?;
            active
        };
        let status = if was_active {
            let detail = (!remote_revoked).then(|| AiError::detail("unknown", "remote revocation unconfirmed; you can also disconnect BillieWeather in ChatGPT Settings"));
            {
                let mut inner = self.inner.lock().unwrap();
                inner.state = "not_connected".into();
                inner.error_code = None;
                inner.detail = detail.and_then(|d| d.detail);
            }
            self.emit_status()
        } else {
            self.emit_status()
        };
        Ok((remote_revoked, status))
    }
}
