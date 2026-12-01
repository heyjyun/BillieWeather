//! Three independent Development-only Keychain entries for the Mac operator.
//! IPC returns presence only. The backend has its own encrypted credentials.
use crate::local_ai::common::{gate, validate_secret, AiError, AiResult, Keychain, Secrets};
use serde::Serialize;
use std::sync::Mutex;

const TIERS: [&str; 3] = ["S1", "S2", "S3"];
static CHANGES: Mutex<()> = Mutex::new(());

fn reference(tier: &str) -> AiResult<&'static str> {
    match tier {
        "S1" => Ok("BAIE_S1_GEMINI_API_KEY"),
        "S2" => Ok("BAIE_S2_GEMINI_API_KEY"),
        "S3" => Ok("BAIE_S3_GEMINI_API_KEY"),
        _ => Err(AiError::code("unsupported_capability")),
    }
}

#[derive(Serialize)]
pub struct Status {
    configured: bool,
}

fn store(app: &tauri::AppHandle) -> AiResult<Keychain> {
    let identifier = &app.config().identifier;
    gate(identifier)?;
    if !crate::developer_switch::enabled() {
        return Err(AiError::code("unavailable_here"));
    }
    Ok(Keychain { service: format!("{identifier}.baie.development") })
}

fn save(entries: &dyn Secrets, tier: &str, secret: &str) -> AiResult<Status> {
    let target = reference(tier)?;
    let value = validate_secret(secret)?;
    let _lock = CHANGES.lock().map_err(|_| AiError::code("unknown"))?;
    for other in TIERS.into_iter().filter(|other| *other != tier) {
        if entries.get(reference(other)?)?.as_deref() == Some(value.as_str()) {
            return Err(AiError::new("unsupported_capability", "Each BAIE tier needs a distinct credential"));
        }
    }
    entries.set(target, &value)?;
    Ok(Status { configured: true })
}

fn remove(entries: &dyn Secrets, tier: &str) -> AiResult<Status> {
    let target = reference(tier)?;
    let _lock = CHANGES.lock().map_err(|_| AiError::code("unknown"))?;
    entries.delete(target)?;
    Ok(Status { configured: false })
}

#[tauri::command]
pub fn baie_layer_keychain_status(app: tauri::AppHandle, tier: String) -> Result<Status, String> {
    let read = || Ok(Status { configured: store(&app)?.get(reference(&tier)?)?.is_some() });
    read().map_err(|e: AiError| e.to_json(None))
}

#[tauri::command]
pub fn baie_layer_keychain_save(app: tauri::AppHandle, tier: String, secret: String) -> Result<Status, String> {
    store(&app).and_then(|entries| save(&entries, &tier, &secret)).map_err(|e| e.to_json(None))
}

#[tauri::command]
pub fn baie_layer_keychain_remove(app: tauri::AppHandle, tier: String) -> Result<Status, String> {
    store(&app).and_then(|entries| remove(&entries, &tier)).map_err(|e| e.to_json(None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_ai::common::MemorySecrets;

    #[test]
    fn independently_replaces_and_deletes_without_returning_credentials() {
        let entries = MemorySecrets::default();
        assert!(save(&entries, "S0", "synthetic-alpha").is_err());
        let status = save(&entries, "S2", "synthetic-alpha").unwrap();
        assert_eq!(serde_json::to_value(status).unwrap(), serde_json::json!({"configured": true}));
        assert!(save(&entries, "S3", "synthetic-alpha").is_err());
        save(&entries, "S3", "synthetic-bravo").unwrap();
        save(&entries, "S2", "synthetic-charlie").unwrap();
        assert_eq!(entries.get(reference("S2").unwrap()).unwrap().as_deref(), Some("synthetic-charlie"));
        assert!(remove(&entries, "S2").is_ok());
        assert!(entries.get(reference("S2").unwrap()).unwrap().is_none());
        assert_eq!(entries.get(reference("S3").unwrap()).unwrap().as_deref(), Some("synthetic-bravo"));
    }
}
