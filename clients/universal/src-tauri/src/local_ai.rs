//! Local Agents and Local Models on this device (AI Architecture V2, docs/architecture/ai-architecture-v2.md).
//! Contract: clients/universal/src/services/ai/contract.ts (LOCAL_AI_COMMANDS). Stub until implemented.
use serde_json::Value;

fn unavailable() -> String {
    r#"{"code":"unavailable_here","detail":"not implemented in this build"}"#.to_string()
}

#[tauri::command]
pub async fn local_ai_detect() -> Result<Vec<Value>, String> {
    Ok(Vec::new())
}

#[tauri::command]
pub async fn local_ai_list_models(id: String, endpoint: Option<String>) -> Result<Vec<Value>, String> {
    let _ = (id, endpoint);
    Err(unavailable())
}

#[tauri::command]
pub async fn local_ai_test(id: String, model: String, endpoint: Option<String>) -> Result<Value, String> {
    let _ = (id, model, endpoint);
    Err(unavailable())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn local_ai_stream(request_id: String, id: String, model: String, instructions: String, input: Vec<Value>, endpoint: Option<String>) -> Result<Value, String> {
    let _ = (request_id, id, model, instructions, input, endpoint);
    Err(unavailable())
}

#[tauri::command]
pub async fn local_ai_cancel_stream(request_id: String) -> Result<(), String> {
    let _ = request_id;
    Ok(())
}
