//! Local Agents and Local Models on this Mac (AI Architecture V2, docs/architecture/ai-architecture-v2.md).
//! Contract: clients/universal/src/services/ai/contract.ts (LOCAL_AI_COMMANDS, LOCAL_AI_EVENTS).
//!
//! Developer-only: everything real is compiled only with the `developer-ai` feature on macOS, and every
//! command also refuses unless the running identifier is the Dev app's (`common::gate`). Otherwise the
//! commands answer `{"code":"unavailable_here"}`.
//!
//! - Claude Code: detected (`claude --version`, `claude auth status`). Runs only as `claude --bare -p`
//!   with the developer's own Anthropic API key (Cloud APIs), never through a Claude.ai sign-in.
//! - Codex: detected (`codex --version`, `codex login status`); runs `codex exec --json` read-only with
//!   its shell, browser, apps and plugins switched off.
//! - Both CLIs run only under a generated macOS sandbox profile (`local_ai/sandbox.rs`) that passed its
//!   self-check on this Mac: no BillieWeather data, Keychain files or personal folders; HTTPS only.
//! - Ollama, LM Studio, Apple MLX (`mlx_lm.server`): OpenAI-compatible servers on loopback only.
//! - OpenClaw Gateway (Advanced): loopback, with a token the developer enters (Keychain).
use serde_json::Value;

#[cfg(all(feature = "developer-ai", target_os = "macos"))]
#[path = "local_ai/common.rs"]
pub(crate) mod common;

#[cfg(all(feature = "developer-ai", target_os = "macos"))]
#[path = "local_ai/cli.rs"]
mod cli;

#[cfg(all(feature = "developer-ai", target_os = "macos"))]
#[path = "local_ai/sandbox.rs"]
mod sandbox;

#[cfg(all(feature = "developer-ai", target_os = "macos"))]
#[path = "local_ai/imp.rs"]
mod imp;

#[cfg(all(test, feature = "developer-ai", target_os = "macos"))]
#[path = "local_ai/tests.rs"]
pub(crate) mod tests;

#[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
pub(crate) fn unavailable() -> String {
    r#"{"code":"unavailable_here","detail":"developer AI is not part of this build"}"#.to_string()
}

#[tauri::command]
pub async fn local_ai_detect(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    return crate::developer_switch::run(async { imp::detect_command(&app).await.map_err(|e| e.to_json(None)) }).await;
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = app;
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn local_ai_list_models(app: tauri::AppHandle, id: String, endpoint: Option<String>) -> Result<Vec<Value>, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    return crate::developer_switch::run(async { imp::list_models_command(&app, &id, endpoint.as_deref()).await.map_err(|e| e.to_json(None)) }).await;
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, id, endpoint);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn local_ai_test(app: tauri::AppHandle, id: String, model: String, endpoint: Option<String>) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    return crate::developer_switch::run(async { imp::test_command(&app, &id, &model, endpoint.as_deref()).await.map_err(|e| e.to_json(None)) }).await;
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, id, model, endpoint);
        Err(unavailable())
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn local_ai_stream(app: tauri::AppHandle, request_id: String, id: String, model: String, instructions: String, input: Vec<Value>, endpoint: Option<String>, config_revision: Option<String>, task: Option<String>, feature: Option<String>) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    return crate::developer_switch::run(async { imp::stream_command(&app, &request_id, &id, &model, &instructions, input, endpoint.as_deref(), config_revision.as_deref(), task.as_deref(), feature.as_deref().unwrap_or("")).await.map_err(|e| e.to_json(Some(&request_id))) }).await;
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, request_id, id, model, instructions, input, endpoint, config_revision, task, feature);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn local_ai_cancel_stream(request_id: String) -> Result<(), String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    { crate::developer_switch::cancel_consent(&request_id); imp::LOCAL_REQUESTS.cancel(&request_id); }
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    let _ = request_id;
    Ok(())
}

/// Saves the OpenClaw Gateway token straight into the Keychain (`<id>.developer-ai.local`), and its
/// loopback endpoint in the non-secret settings.
#[tauri::command]
pub async fn local_ai_save_token(app: tauri::AppHandle, id: String, token: String, endpoint: Option<String>) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    return crate::developer_switch::run(async { imp::save_token_command(&app, &id, &token, endpoint.as_deref()).await.map_err(|e| e.to_json(None)) }).await;
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, id, token, endpoint);
        Err(unavailable())
    }
}

/// Removes the OpenClaw Gateway token from the Keychain.
#[tauri::command]
pub async fn local_ai_remove_token(app: tauri::AppHandle, id: String) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    return crate::developer_switch::run(async { imp::remove_token_command(&app, &id).await.map_err(|e| e.to_json(None)) }).await;
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, id);
        Err(unavailable())
    }
}

/// Without the feature every command refuses the same way.
#[cfg(all(test, not(all(feature = "developer-ai", target_os = "macos"))))]
mod gating_tests {
    #[test]
    fn without_the_feature_commands_are_unavailable_here() {
        let value: Value = serde_json::from_str(&super::unavailable()).unwrap();
        assert_eq!(value["code"], "unavailable_here");
    }
    use serde_json::Value;
}
