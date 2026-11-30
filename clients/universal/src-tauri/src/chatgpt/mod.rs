//! Sign in with ChatGPT (OpenAI plan usage) for the Mac Dev app. Contract:
//! clients/universal/src/services/ai/contract.ts (CHATGPT_COMMANDS / CHATGPT_EVENTS). Stub until implemented.
use serde_json::{json, Value};

#[tauri::command]
pub async fn chatgpt_status() -> Result<Value, String> {
    Ok(json!({"supported": false, "planUsageGranted": false, "state": "unavailable_here"}))
}
