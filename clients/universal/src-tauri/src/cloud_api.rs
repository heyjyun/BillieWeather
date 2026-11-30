//! Cloud API providers (OpenAI, Anthropic, Gemini, custom endpoint) for Mac Dev App's developer-only
//! AI Connections. Keys live in the Keychain; the WebView never reads them. Contract:
//! clients/universal/src/services/ai/contract.ts (CLOUD_API_COMMANDS). Stub until implemented.
use serde_json::Value;

fn unavailable() -> String {
    r#"{"code":"unavailable_here","detail":"not implemented in this build"}"#.to_string()
}

#[tauri::command]
pub async fn cloud_api_list() -> Result<Vec<Value>, String> { Ok(Vec::new()) }

#[tauri::command]
pub async fn cloud_api_save_key(id: String, api_key: String, endpoint: Option<String>) -> Result<Value, String> { let _ = (id, api_key, endpoint); Err(unavailable()) }

#[tauri::command]
pub async fn cloud_api_remove_key(id: String) -> Result<Value, String> { let _ = id; Err(unavailable()) }

#[tauri::command]
pub async fn cloud_api_list_models(id: String) -> Result<Vec<Value>, String> { let _ = id; Err(unavailable()) }

#[tauri::command]
pub async fn cloud_api_test(id: String, model: String) -> Result<Value, String> { let _ = (id, model); Err(unavailable()) }

#[tauri::command]
pub async fn cloud_api_stream(request_id: String, id: String, model: String, instructions: String, input: Vec<Value>) -> Result<Value, String> { let _ = (request_id, id, model, instructions, input); Err(unavailable()) }

#[tauri::command]
pub async fn cloud_api_cancel_stream(request_id: String) -> Result<(), String> { let _ = request_id; Ok(()) }
