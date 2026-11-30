//! Cloud API providers (OpenAI, Anthropic, Gemini, custom OpenAI-compatible endpoint) for Mac Dev App's
//! developer-only AI Connections, with the developer's own keys. Contract:
//! clients/universal/src/services/ai/contract.ts (CLOUD_API_COMMANDS, CLOUD_API_EVENTS).
//!
//! Keys go straight into the Keychain (service `<identifier>.developer-ai.cloud`, account = provider id)
//! and are never returned to the WebView (`hasKey` only), logged, or written to a file. Endpoints and the
//! last verification live in the non-secret `developer-ai.json` in the app config folder. Compiled only
//! with the `developer-ai` feature on macOS, and refused at runtime outside the Dev identifier.
use serde_json::Value;

#[cfg(all(feature = "developer-ai", target_os = "macos"))]
#[path = "cloud_api/imp.rs"]
mod imp;

#[cfg(all(test, feature = "developer-ai", target_os = "macos"))]
#[path = "cloud_api/tests.rs"]
mod tests;

#[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
use crate::local_ai::unavailable;

#[tauri::command]
pub async fn cloud_api_list(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    return imp::list_command(&app).map_err(|e| e.to_json(None));
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = app;
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn cloud_api_save_key(app: tauri::AppHandle, id: String, api_key: String, endpoint: Option<String>) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    return imp::save_key_command(&app, &id, api_key, endpoint.as_deref()).map_err(|e| e.to_json(None));
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, id, api_key, endpoint);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn cloud_api_remove_key(app: tauri::AppHandle, id: String) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    return imp::remove_key_command(&app, &id).map_err(|e| e.to_json(None));
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, id);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn cloud_api_list_models(app: tauri::AppHandle, id: String) -> Result<Vec<Value>, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    return crate::developer_switch::run(async { imp::list_models_command(&app, &id).await.map_err(|e| e.to_json(None)) }).await;
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, id);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn cloud_api_test(app: tauri::AppHandle, id: String, model: String) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    return crate::developer_switch::run(async { imp::test_command(&app, &id, &model).await.map_err(|e| e.to_json(None)) }).await;
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, id, model);
        Err(unavailable())
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn cloud_api_stream(app: tauri::AppHandle, request_id: String, id: String, model: String, instructions: String, input: Vec<Value>, config_revision: Option<String>, feature: Option<String>) -> Result<Value, String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    return crate::developer_switch::run(async { imp::stream_command(&app, &request_id, &id, &model, &instructions, input, config_revision.as_deref(), feature.as_deref().unwrap_or("")).await.map_err(|e| e.to_json(Some(&request_id))) }).await;
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    {
        let _ = (app, request_id, id, model, instructions, input, config_revision, feature);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn cloud_api_cancel_stream(request_id: String) -> Result<(), String> {
    #[cfg(all(feature = "developer-ai", target_os = "macos"))]
    { crate::developer_switch::cancel_consent(&request_id); imp::CLOUD_REQUESTS.cancel(&request_id); }
    #[cfg(not(all(feature = "developer-ai", target_os = "macos")))]
    let _ = request_id;
    Ok(())
}
