//! OpenAI Responses, Anthropic Messages and OpenAI-compatible chat (Gemini, custom) with the developer's
//! own keys from the Keychain.
use crate::local_ai::common::{
    chat_stream, classify_transport, ensure_success, gate, guarded, http_client, is_loopback_host, normalize_endpoint, now_iso, parse_input, parse_model_list, read_capped_large, read_sse,
    redact, stream_error, test_messages, validate_secret, AiError, AiResult, ChatTarget, DeltaSink, Env, Message, Model, Requests, Secrets, Settings, StreamResult, Usage, STREAM_TIMEOUT,
    TEST_INSTRUCTIONS, TEST_TIMEOUT,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;
use tokio::sync::watch;

// Snapshot the endpoint and its credential together. A rotation may happen during
// transport, but can never redirect an already authorized payload to a new host.
static CONFIG_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
pub static CLOUD_REQUESTS: Requests = Requests::new();
pub const DELTA_EVENT: &str = "cloud_api://delta";
pub const ANTHROPIC_VERSION: &str = "2023-06-01";
const ANTHROPIC_MAX_TOKENS: u32 = 4096;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Cloud {
    OpenAi,
    Anthropic,
    Gemini,
    Custom,
}

impl Cloud {
    pub const ALL: [Cloud; 4] = [Cloud::OpenAi, Cloud::Anthropic, Cloud::Gemini, Cloud::Custom];
    pub fn parse(id: &str) -> AiResult<Cloud> {
        Cloud::ALL.into_iter().find(|c| c.id() == id).ok_or_else(|| AiError::new("unsupported_capability", "unknown cloud provider"))
    }
    pub fn id(self) -> &'static str {
        match self {
            Cloud::OpenAi => "openai",
            Cloud::Anthropic => "anthropic",
            Cloud::Gemini => "gemini",
            Cloud::Custom => "openai_compatible",
        }
    }
}

/// The fixed provider endpoints (replaceable only in tests).
#[derive(Clone)]
pub struct Bases {
    pub openai: String,
    pub anthropic: String,
    pub gemini: String,
}

impl Default for Bases {
    fn default() -> Bases {
        Bases {
            openai: "https://api.openai.com/v1".into(),
            anthropic: "https://api.anthropic.com/v1".into(),
            gemini: "https://generativelanguage.googleapis.com/v1beta/openai".into(),
        }
    }
}

pub struct CloudRuntime {
    pub secrets: Box<dyn Secrets>,
    pub settings: Settings,
    pub bases: Bases,
}

/// `NativeCloudProvider`. Has no field that could hold a key.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CloudProvider {
    pub id: &'static str,
    pub has_key: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endpoint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<Model>>,
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verified_at: Option<String>,
    /// Opaque revision of provider + endpoint + key presence + last change; consent binds to it.
    pub config_revision: String,
}

fn state_for(code: &str) -> &'static str {
    match code {
        "reauthorization_required" => "reauthorization_required",
        "usage_limit" => "usage_limit_reached",
        _ => "failed",
    }
}

impl CloudRuntime {
    pub fn from_env(env: &Env) -> CloudRuntime {
        CloudRuntime { secrets: Box::new(env.cloud_secrets()), settings: env.settings(), bases: Bases::default() }
    }

    fn saved(&self, kind: Cloud) -> Value {
        self.settings.get("cloud", kind.id())
    }

    pub fn base(&self, kind: Cloud) -> AiResult<String> {
        match kind {
            Cloud::OpenAi => Ok(self.bases.openai.clone()),
            Cloud::Anthropic => Ok(self.bases.anthropic.clone()),
            Cloud::Gemini => Ok(self.bases.gemini.clone()),
            Cloud::Custom => self.saved(kind).get("endpoint").and_then(Value::as_str).map(str::to_string).ok_or_else(|| AiError::new("unsupported_capability", "enter the endpoint first")),
        }
    }

    fn key(&self, kind: Cloud) -> AiResult<String> {
        if self.saved(kind)["pendingChange"] == true {
            return Err(AiError::new("consent_required", "incomplete credential change"));
        }
        self.secrets.get(kind.id())?.ok_or_else(|| AiError::new("reauthorization_required", "no API key is saved for this provider"))
    }

    pub fn describe(&self, kind: Cloud) -> CloudProvider {
        let has_key = self.secrets.get(kind.id()).ok().flatten().is_some();
        let saved = self.saved(kind);
        let text = |name: &str| saved.get(name).and_then(Value::as_str).map(str::to_string);
        let verified_at = text("verifiedAt").filter(|_| has_key && saved["pendingChange"] != true);
        let error_code = text("errorCode").filter(|_| has_key && verified_at.is_none());
        let state = if !has_key {
            "not_connected"
        } else if verified_at.is_some() {
            "connected"
        } else if let Some(code) = &error_code {
            state_for(code)
        } else {
            "not_connected"
        };
        let endpoint = self.base(kind).ok();
        let config_revision = crate::local_ai::common::revision(&["cloud", kind.id(), endpoint.as_deref().unwrap_or(""), if has_key { "key" } else { "nokey" }, text("changedAt").as_deref().unwrap_or("")]);
        CloudProvider {
            id: kind.id(),
            has_key,
            config_revision,
            endpoint,
            models: None,
            state,
            detail: if error_code.is_some() { text("detail") } else { None },
            error_code,
            verified_at,
        }
    }

    pub fn save_key(&self, kind: Cloud, api_key: &str, endpoint: Option<&str>) -> AiResult<CloudProvider> {
        let key = validate_secret(api_key)?;
        let endpoint = endpoint.filter(|e| !e.trim().is_empty());
        let endpoint = match kind {
            Cloud::Custom => match endpoint {
                Some(raw) => Some(normalize_endpoint(raw, false)?),
                None if self.base(kind).is_ok() => None,
                None => return Err(AiError::new("unsupported_capability", "enter the endpoint for this custom API")),
            },
            _ if endpoint.is_some() => return Err(AiError::new("unsupported_capability", "this provider's endpoint is fixed")),
            _ => None,
        };
        let _guard = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        self.settings.update("cloud", kind.id(), |entry| {
            entry.insert("pendingChange".into(), json!(true));
            entry.remove("verifiedAt");
            entry.insert("changedAt".into(), json!(crate::local_ai::common::change_stamp()));
        })?;
        self.secrets.set(kind.id(), &key)?;
        self.settings.update("cloud", kind.id(), |entry| {
            for name in ["verifiedAt", "model", "errorCode", "detail"] {
                entry.remove(name);
            }
            entry.remove("pendingChange");
            if let Some(endpoint) = endpoint {
                entry.insert("endpoint".into(), json!(endpoint));
            }
            entry.insert("changedAt".into(), json!(crate::local_ai::common::change_stamp()));
        })?;
        Ok(self.describe(kind))
    }

    pub fn remove_key(&self, kind: Cloud) -> AiResult<CloudProvider> {
        let _guard = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        self.secrets.delete(kind.id())?;
        self.settings.update("cloud", kind.id(), |entry| {
            for name in ["verifiedAt", "model", "errorCode", "detail"] {
                entry.remove(name);
            }
            entry.insert("changedAt".into(), json!(crate::local_ai::common::change_stamp()));
        })?;
        Ok(self.describe(kind))
    }

    fn is_local(&self, base: &str) -> bool {
        url::Url::parse(base).ok().and_then(|u| u.host().map(|h| is_loopback_host(&h))).unwrap_or(false)
    }

    fn request_base(&self, kind: Cloud) -> AiResult<String> {
        let base = self.base(kind)?;
        #[cfg(test)]
        if !self.is_local(&base) {
            return Err(AiError::new("permission_denied", "automated cloud tests require a loopback fixture"));
        }
        Ok(base)
    }

    pub async fn list_models(&self, kind: Cloud) -> AiResult<Vec<Model>> {
        let (key, base) = {
            let _guard = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            (self.key(kind)?, self.request_base(kind)?)
        };
        let local = self.is_local(&base);
        let client = http_client(local)?;
        let request = match kind {
            Cloud::Anthropic => client.get(format!("{base}/models?limit=1000")).header("x-api-key", &key).header("anthropic-version", ANTHROPIC_VERSION),
            _ => client.get(format!("{base}/models")).bearer_auth(&key),
        }
        .timeout(Duration::from_secs(20));
        let response = request.send().await.map_err(|e| classify_transport(&e, local))?;
        let response = ensure_success(response, local, Some(&key)).await?;
        let mut models = parse_model_list(&read_capped_large(response, local).await?)?;
        match kind {
            Cloud::OpenAi => models.retain(|m| openai_text_model(&m.id)),
            Cloud::Gemini => {
                for model in &mut models {
                    if let Some(id) = model.id.strip_prefix("models/") {
                        if model.display_name == model.id {
                            model.display_name = id.to_string();
                        }
                        model.id = id.to_string();
                    }
                }
            }
            _ => {}
        }
        Ok(models)
    }

    #[allow(clippy::too_many_arguments)]
    #[cfg(test)]
    pub async fn stream(&self, kind: Cloud, model: &str, instructions: &str, messages: &[Message], signal: watch::Receiver<bool>, deadline: Duration, on_delta: DeltaSink<'_>) -> AiResult<StreamResult> {
        self.stream_bound(kind, model, instructions, messages, signal, deadline, on_delta, None).await
    }

    #[allow(clippy::too_many_arguments)]
    async fn stream_bound(&self, kind: Cloud, model: &str, instructions: &str, messages: &[Message], signal: watch::Receiver<bool>, deadline: Duration, on_delta: DeltaSink<'_>, revision: Option<&str>) -> AiResult<StreamResult> {
        if model.trim().is_empty() {
            return Err(AiError::new("unsupported_capability", "choose a model first"));
        }
        crate::local_ai::common::refuse_sensitive(instructions, messages)?;
        let (key, base) = {
            let _guard = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(expected) = revision {
                crate::local_ai::common::check_revision(Some(expected), &self.describe(kind).config_revision)?;
            }
            (self.key(kind)?, self.request_base(kind)?)
        };
        let local = self.is_local(&base);
        let client = http_client(local)?;
        let work = async {
            match kind {
                Cloud::OpenAi => responses_stream(&client, &base, &key, model, instructions, messages, on_delta).await,
                Cloud::Anthropic => anthropic_stream(&client, &base, &key, model, instructions, messages, on_delta).await,
                Cloud::Gemini | Cloud::Custom => chat_stream(&client, &ChatTarget { base: &base, bearer: Some(&key), local }, model, instructions, messages, on_delta).await,
            }
        };
        guarded(signal, deadline, work).await
    }

    /// Real minimal inference with a synthetic prompt; the outcome is remembered (non-secret).
    #[cfg(test)]
    pub async fn test(&self, kind: Cloud, model: &str) -> AiResult<CloudProvider> {
        let before = self.describe(kind).config_revision;
        self.test_bound(kind, model, &before).await
    }

    async fn test_bound(&self, kind: Cloud, model: &str, before: &str) -> AiResult<CloudProvider> {
        let (_keep, signal) = watch::channel(false);
        let outcome = self.stream_bound(kind, model, TEST_INSTRUCTIONS, &test_messages(), signal, TEST_TIMEOUT, &|_| {}, Some(before)).await.and_then(|r| {
            if r.text.trim().is_empty() { Err(AiError::new("invalid_response", "the test answer was empty")) } else { Ok(r) }
        });
        let _guard = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        crate::local_ai::common::check_revision(Some(before), &self.describe(kind).config_revision)?;
        let model = model.to_string();
        match &outcome {
            Ok(_) => self.settings.update("cloud", kind.id(), |entry| {
                entry.insert("verifiedAt".into(), json!(now_iso()));
                entry.insert("model".into(), json!(model));
                entry.remove("errorCode");
                entry.remove("detail");
            })?,
            Err(error) => {
                let error = error.clone();
                self.settings.update("cloud", kind.id(), |entry| {
                    entry.remove("verifiedAt");
                    entry.insert("errorCode".into(), json!(error.code));
                    match &error.detail {
                        Some(detail) => entry.insert("detail".into(), json!(detail)),
                        None => entry.remove("detail"),
                    };
                })?
            }
        }
        Ok(self.describe(kind))
    }
}

/// Text-generation models only (the OpenAI list also holds embeddings, audio and image models).
pub fn openai_text_model(id: &str) -> bool {
    let id = id.to_ascii_lowercase();
    let chat = id.starts_with("gpt-") || id.starts_with("chatgpt-") || id.starts_with('o') && id.chars().nth(1).is_some_and(|c| c.is_ascii_digit());
    let other = ["embedding", "tts", "whisper", "dall-e", "moderation", "transcribe", "audio", "realtime", "image", "search", "davinci", "babbage"].iter().any(|s| id.contains(s));
    chat && !other
}

fn input_items(messages: &[Message]) -> Vec<Value> {
    messages.iter().map(|m| json!({ "role": m.role, "content": m.content })).collect()
}

pub fn responses_body(model: &str, instructions: &str, messages: &[Message]) -> Value {
    let mut body = json!({ "model": model, "input": input_items(messages), "stream": true, "store": false });
    if !instructions.trim().is_empty() {
        body["instructions"] = json!(instructions);
    }
    body
}

/// OpenAI Responses API. Terminal success: `response.completed`.
pub async fn responses_stream(client: &reqwest::Client, base: &str, key: &str, model: &str, instructions: &str, messages: &[Message], on_delta: DeltaSink<'_>) -> AiResult<StreamResult> {
    let response = client.post(format!("{base}/responses")).bearer_auth(key).header("accept", "text/event-stream").json(&responses_body(model, instructions, messages)).send().await.map_err(|e| classify_transport(&e, false))?;
    let response = ensure_success(response, false, Some(key)).await?;
    let mut text = String::new();
    let mut usage = None;
    let done = read_sse(response, false, |event| {
        let value: Value = serde_json::from_str(&event.data).map_err(|_| AiError::new("invalid_response", "an event was not JSON"))?;
        match value.get("type").and_then(Value::as_str).unwrap_or(event.event.as_str()) {
            "response.output_text.delta" => {
                if let Some(delta) = value.get("delta").and_then(Value::as_str) {
                    text.push_str(delta);
                    on_delta(delta);
                }
                Ok(false)
            }
            "response.completed" => {
                usage = value.pointer("/response/usage").map(|u| Usage { input_tokens: u.get("input_tokens").and_then(Value::as_u64), output_tokens: u.get("output_tokens").and_then(Value::as_u64) }).filter(|u| !u.is_empty());
                Ok(true)
            }
            "response.incomplete" => {
                let reason = value.pointer("/response/incomplete_details/reason").and_then(Value::as_str).unwrap_or("incomplete");
                Err(AiError::new("incomplete", format!("the response is incomplete ({})", redact(reason, Some(key)))))
            }
            "response.failed" => Err(stream_error(value.pointer("/response").unwrap_or(&value), Some(key))),
            "error" => Err(stream_error(&json!({ "error": value.get("error").cloned().unwrap_or(value.clone()) }), Some(key))),
            _ => Ok(false),
        }
    })
    .await?;
    if !done {
        return Err(AiError::new("incomplete", "the stream ended before response.completed"));
    }
    Ok(StreamResult { text, usage, request_id: None })
}

pub fn anthropic_body(model: &str, instructions: &str, messages: &[Message]) -> Value {
    let mut body = json!({ "model": model, "max_tokens": ANTHROPIC_MAX_TOKENS, "messages": input_items(messages), "stream": true });
    if !instructions.trim().is_empty() {
        body["system"] = json!(instructions);
    }
    body
}

/// Anthropic Messages API. Terminal success: `message_stop`.
pub async fn anthropic_stream(client: &reqwest::Client, base: &str, key: &str, model: &str, instructions: &str, messages: &[Message], on_delta: DeltaSink<'_>) -> AiResult<StreamResult> {
    let response = client
        .post(format!("{base}/messages"))
        .header("x-api-key", key)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .header("accept", "text/event-stream")
        .json(&anthropic_body(model, instructions, messages))
        .send()
        .await
        .map_err(|e| classify_transport(&e, false))?;
    let response = ensure_success(response, false, Some(key)).await?;
    let mut text = String::new();
    let mut usage = Usage::default();
    let mut stop_reason: Option<String> = None;
    let done = read_sse(response, false, |event| {
        let value: Value = serde_json::from_str(&event.data).map_err(|_| AiError::new("invalid_response", "an event was not JSON"))?;
        match value.get("type").and_then(Value::as_str).unwrap_or(event.event.as_str()) {
            "message_start" => {
                usage.input_tokens = value.pointer("/message/usage/input_tokens").and_then(Value::as_u64);
                Ok(false)
            }
            "content_block_delta" => {
                if value.pointer("/delta/type").and_then(Value::as_str) == Some("text_delta") {
                    if let Some(delta) = value.pointer("/delta/text").and_then(Value::as_str) {
                        text.push_str(delta);
                        on_delta(delta);
                    }
                }
                Ok(false)
            }
            "message_delta" => {
                if let Some(reason) = value.pointer("/delta/stop_reason").and_then(Value::as_str) {
                    stop_reason = Some(reason.to_string());
                }
                if let Some(output) = value.pointer("/usage/output_tokens").and_then(Value::as_u64) {
                    usage.output_tokens = Some(output);
                }
                Ok(false)
            }
            "message_stop" => Ok(true),
            "error" => Err(anthropic_error(&value, key)),
            _ => Ok(false),
        }
    })
    .await?;
    if !done {
        return Err(AiError::new("incomplete", "the stream ended before message_stop"));
    }
    if stop_reason.as_deref() == Some("max_tokens") {
        return Err(AiError::new("incomplete", "the model stopped at its output limit"));
    }
    Ok(StreamResult { text, usage: (!usage.is_empty()).then_some(usage), request_id: None })
}

fn anthropic_error(value: &Value, key: &str) -> AiError {
    let kind = value.pointer("/error/type").and_then(Value::as_str).unwrap_or("");
    let message = redact(value.pointer("/error/message").and_then(Value::as_str).unwrap_or("the provider reported an error"), Some(key));
    let code = match kind {
        "authentication_error" => "reauthorization_required",
        "permission_error" => "permission_denied",
        "rate_limit_error" | "billing_error" => "usage_limit",
        "overloaded_error" | "api_error" => "provider_unavailable",
        "invalid_request_error" | "not_found_error" | "request_too_large" => "unsupported_capability",
        "timeout_error" => "timeout",
        _ => "provider_unavailable",
    };
    AiError::new(code, message)
}

// ─── Commands ────────────────────────────────────────────────────────────────────────────────

fn runtime(app: &tauri::AppHandle) -> AiResult<CloudRuntime> {
    gate(&tauri::Manager::config(app).identifier)?;
    if !crate::developer_switch::enabled() { return Err(AiError::new("unavailable_here", "AI Connections is off")); }
    Ok(CloudRuntime::from_env(&Env::from_app(app)?))
}

fn value(provider: CloudProvider) -> Value {
    serde_json::to_value(provider).unwrap_or(Value::Null)
}

pub fn list_command(app: &tauri::AppHandle) -> AiResult<Vec<Value>> {
    let runtime = runtime(app)?;
    Ok(Cloud::ALL.into_iter().map(|kind| value(runtime.describe(kind))).collect())
}

pub fn save_key_command(app: &tauri::AppHandle, id: &str, api_key: String, endpoint: Option<&str>) -> AiResult<Value> {
    let runtime = runtime(app)?;
    let result = runtime.save_key(Cloud::parse(id)?, &api_key, endpoint);
    drop(api_key);
    result.map(value)
}

pub fn remove_key_command(app: &tauri::AppHandle, id: &str) -> AiResult<Value> {
    let runtime = runtime(app)?;
    runtime.remove_key(Cloud::parse(id)?).map(value)
}

pub async fn list_models_command(app: &tauri::AppHandle, id: &str) -> AiResult<Vec<Value>> {
    let runtime = runtime(app)?;
    let models = runtime.list_models(Cloud::parse(id)?).await?;
    Ok(models.iter().map(|m| serde_json::to_value(m).unwrap_or(Value::Null)).collect())
}

pub async fn test_command(app: &tauri::AppHandle, id: &str, model: &str) -> AiResult<Value> {
    let runtime = runtime(app)?;
    let kind = Cloud::parse(id)?;
    let base = runtime.base(kind)?;
    let before = runtime.describe(kind).config_revision;
    crate::developer_switch::confirm(app, None, "connection_test", id, model, &base).await?;
    crate::local_ai::common::check_revision(Some(&before), &runtime.describe(kind).config_revision)?;
    runtime.test_bound(kind, model, &before).await.map(value)
}

pub async fn stream_command(app: &tauri::AppHandle, request_id: &str, id: &str, model: &str, instructions: &str, input: Vec<Value>, config_revision: Option<&str>, feature: &str) -> AiResult<Value> {
    let runtime = runtime(app)?;
    let kind = Cloud::parse(id)?;
    let messages = parse_input(input)?;
    crate::local_ai::common::check_revision(config_revision, &runtime.describe(kind).config_revision)?;
    let saved = runtime.saved(kind);
    if saved["verifiedAt"].as_str().is_none() || saved["model"].as_str() != Some(model) {
        return Err(AiError::new("consent_required", "model requires verification"));
    }
    let base = runtime.base(kind)?;
    crate::developer_switch::confirm(app, Some(request_id), feature, id, model, &base).await?;
    crate::local_ai::common::check_revision(config_revision, &runtime.describe(kind).config_revision)?;
    let registration = CLOUD_REQUESTS.register(request_id)?;
    let emitter = app.clone();
    let rid = request_id.to_string();
    let sink = move |delta: &str| {
        use tauri::Emitter;
        let _ = emitter.emit(DELTA_EVENT, json!({ "requestId": rid, "delta": delta }));
    };
    let mut result = runtime.stream_bound(kind, model, instructions, &messages, registration.signal(), STREAM_TIMEOUT, &sink, config_revision).await?;
    drop(registration);
    result.request_id = Some(request_id.to_string());
    Ok(serde_json::to_value(result).unwrap_or(Value::Null))
}
