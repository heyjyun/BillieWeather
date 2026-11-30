//! Sign in with ChatGPT (OpenAI plan usage) for BillieWeather Mac Dev App's developer-only AI
//! Connections. Contract: clients/universal/src/services/ai/contract.ts (CHATGPT_COMMANDS /
//! CHATGPT_EVENTS). Design: docs/architecture/chatgpt-oauth.md.
//!
//! Two gates, both required:
//! 1. Build: the implementation exists only with Cargo feature `developer-ai` on macOS (scripts/tauri.mjs
//!    enables it for BILLIE_VARIANT=dev only). Without it every command compiles to a refusal.
//! 2. Runtime: the running identifier must be the Dev identifier (`variant::developer_ai_allowed`).
//!
//! Refusals: `chatgpt_status` answers {"supported": false, "state": "unavailable_here"}; every other
//! command fails with {"code":"unavailable_here"}.
use serde_json::{json, Value};

#[cfg(all(feature = "developer-ai", target_os = "macos"))]
mod api;
#[cfg(all(feature = "developer-ai", target_os = "macos"))]
mod config;
#[cfg(all(feature = "developer-ai", target_os = "macos"))]
mod crypto;
#[cfg(all(feature = "developer-ai", target_os = "macos"))]
mod error;
#[cfg(all(feature = "developer-ai", target_os = "macos"))]
mod idtoken;
#[cfg(all(feature = "developer-ai", target_os = "macos"))]
mod oauth;
#[cfg(all(feature = "developer-ai", target_os = "macos"))]
mod service;
#[cfg(all(feature = "developer-ai", target_os = "macos"))]
mod store;
#[cfg(all(test, feature = "developer-ai", target_os = "macos"))]
mod tests;

#[allow(dead_code)]
/// Whether this binary contains the implementation at all.
pub const BUILT_IN: bool = cfg!(all(feature = "developer-ai", target_os = "macos"));

pub fn unavailable() -> String {
    json!({ "code": "unavailable_here" }).to_string()
}

pub fn unsupported_status() -> Value {
    json!({ "supported": false, "planUsageGranted": false, "state": "unavailable_here" })
}

#[allow(dead_code)]
/// Both gates: the build has the feature and the running app is the Dev app.
pub fn gate(built_in: bool, identifier: &str) -> Result<(), String> {
    if built_in && crate::variant::developer_ai_allowed(identifier) {
        Ok(())
    } else {
        Err(unavailable())
    }
}

#[cfg(all(feature = "developer-ai", target_os = "macos"))]
mod live {
    use super::error::AiError;
    use super::service::{Browser, EventSink, Service};
    use std::sync::{Arc, OnceLock};
    use tauri::{Emitter, Manager};

    struct WebView(tauri::AppHandle);
    impl EventSink for WebView {
        fn emit(&self, event: &str, payload: serde_json::Value) {
            let _ = self.0.emit(event, payload);
        }
    }

    struct SystemBrowser(tauri::AppHandle);
    impl Browser for SystemBrowser {
        fn open(&self, url: &str) -> Result<(), AiError> {
            use tauri_plugin_opener::OpenerExt;
            // The URL is never logged: it carries state, nonce and possibly id_token_hint.
            self.0.opener().open_url(url, None::<&str>).map_err(|_| AiError::detail("unknown", "the system browser could not be opened"))
        }
    }

    static SERVICE: OnceLock<Arc<Service>> = OnceLock::new();

    pub fn cancel_pending() {
        if let Some(service) = SERVICE.get() { service.cancel_login(); }
    }

    pub fn service(app: &tauri::AppHandle) -> Result<Arc<Service>, String> {
        let identifier = app.config().identifier.clone();
        super::gate(super::BUILT_IN, &identifier)?;
        if !crate::developer_switch::enabled() { return Err(super::unavailable()); }
        if let Some(service) = SERVICE.get() {
            return Ok(service.clone());
        }
        let dir = app.path().app_config_dir().map_err(|_| AiError::detail("unknown", "no app config folder").to_json())?.join("developer-ai");
        let service = Service::new(
            super::config::Settings::default(),
            dir,
            Arc::new(super::store::KeychainSecrets::new(&identifier)),
            Arc::new(WebView(app.clone())),
            Arc::new(SystemBrowser(app.clone())),
        )?;
        Ok(SERVICE.get_or_init(|| Arc::new(service)).clone())
    }
}

#[cfg(all(feature = "developer-ai", target_os = "macos"))]
pub(crate) use live::cancel_pending as cancel_pending_authorization;

#[derive(serde::Deserialize)]
#[allow(dead_code)]
pub struct InputMessage {
    pub role: String,
    pub content: String,
}

#[tauri::command]
pub async fn chatgpt_status(app: tauri::AppHandle) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    {
        Ok(live::service(&app).map(|s| s.status()).unwrap_or_else(|_| unsupported_status()))
    }
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = app;
        Ok(unsupported_status())
    }
}

#[tauri::command]
pub async fn chatgpt_begin_login(app: tauri::AppHandle, account_key: Option<String>) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    {
        crate::developer_switch::run(async {
            let service = live::service(&app)?;
            Ok(service.begin_login(account_key).await.map(|(status, _)| status)?)
        }).await
    }
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, account_key);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn chatgpt_cancel_login(app: tauri::AppHandle) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    {
        Ok(live::service(&app)?.cancel_login())
    }
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = app;
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn chatgpt_list_models(app: tauri::AppHandle) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    {
        crate::developer_switch::run(async {
            let models = live::service(&app)?.list_models().await?;
            Ok(serde_json::to_value(models).unwrap_or_default())
        }).await
    }
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = app;
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn chatgpt_select_model(app: tauri::AppHandle, model: String) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    {
        crate::developer_switch::run(async {
            Ok(live::service(&app)?.select_model(&model).await?)
        }).await
    }
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, model);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn chatgpt_test(app: tauri::AppHandle, model: String) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    {
        crate::developer_switch::run(async {
            let service = live::service(&app)?;
            crate::developer_switch::confirm(&app, None, "connection_test", "chatgpt", &model, service.destination()).await.map_err(|e| e.to_json(None))?;
            Ok(service.test(&model).await)
        }).await
    }
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, model);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn chatgpt_stream(app: tauri::AppHandle, request_id: String, model: String, instructions: String, input: Vec<InputMessage>, timeout_ms: Option<u64>, config_revision: Option<String>, feature: Option<String>) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    {
        crate::developer_switch::run(async {
            let service = live::service(&app)?;
            let input: Vec<api::Message> = input.into_iter().map(|m| api::Message { role: m.role, content: m.content }).collect();
            if input.iter().any(|m| m.role != "user" && m.role != "assistant") {
                return Err(error::AiError::detail("unsupported_capability", "input roles are user or assistant").to_json());
            }
            let timeout = timeout_ms.map(|ms| service::clamp_timeout(std::time::Duration::from_millis(ms.min(600_000))));
            let binding = config_revision.as_deref().ok_or_else(|| error::AiError::new("consent_required"))?;
            crate::developer_switch::confirm(&app, Some(&request_id), feature.as_deref().unwrap_or(""), "chatgpt", &model, service.destination()).await.map_err(|e| e.to_json(Some(&request_id)))?;
            let result = service.stream_bound(&request_id, &model, &instructions, &input, timeout, Some(binding)).await?;
            Ok(serde_json::to_value(result).unwrap_or_default())
        }).await
    }
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, request_id, model, instructions, input, timeout_ms, config_revision, feature);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn chatgpt_cancel_stream(app: tauri::AppHandle, request_id: String) -> Result<(), String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    {
        crate::developer_switch::cancel_consent(&request_id);
        live::service(&app)?.cancel_stream(&request_id);
        Ok(())
    }
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, request_id);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn chatgpt_switch_account(app: tauri::AppHandle, account_key: String) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    {
        crate::developer_switch::run(async {
            Ok(live::service(&app)?.switch_account(&account_key).await?)
        }).await
    }
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, account_key);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn chatgpt_disconnect(app: tauri::AppHandle, account_key: Option<String>) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    {
        crate::developer_switch::run(async {
            let (remote_revoked, status) = live::service(&app)?.disconnect(account_key).await?;
            Ok(json!({ "remoteRevoked": remote_revoked, "status": status }))
        }).await
    }
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, account_key);
        Err(unavailable())
    }
}

#[cfg(test)]
mod gate_tests {
    use super::*;
    use crate::variant::{DEVELOPMENT_IDENTIFIER, PRODUCTION_IDENTIFIER};

    #[test]
    fn the_stable_identifier_is_refused_even_with_the_feature() {
        let refused: Value = serde_json::from_str(&gate(true, PRODUCTION_IDENTIFIER).unwrap_err()).unwrap();
        assert_eq!(refused, json!({ "code": "unavailable_here" }));
        assert!(gate(true, "com.billieweather.client.beta").is_err());
        assert!(gate(true, DEVELOPMENT_IDENTIFIER).is_ok());
    }

    #[test]
    fn a_build_without_the_feature_is_refused_even_as_the_dev_app() {
        assert_eq!(gate(false, DEVELOPMENT_IDENTIFIER).unwrap_err(), r#"{"code":"unavailable_here"}"#);
        assert_eq!(unsupported_status()["supported"], json!(false));
        assert_eq!(unsupported_status()["state"], json!("unavailable_here"));
    }

    /// Default `cargo test` (no feature) is the Stable/public build: the implementation is absent.
    #[cfg(not(feature = "developer-ai"))]
    #[test]
    fn this_build_has_no_chatgpt_implementation() {
        assert!(!BUILT_IN);
        assert!(gate(BUILT_IN, DEVELOPMENT_IDENTIFIER).is_err());
    }
}
