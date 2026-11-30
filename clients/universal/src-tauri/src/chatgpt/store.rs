//! Where sign-ins live.
//!
//! Secrets (one credential record per registration) go to the Keychain, service
//! `<identifier>.developer-ai.chatgpt`, account = the local account key. The non-secret account index
//! (client_id, sub, label, host id, state, selected model) is a JSON file in the app's own config folder,
//! so registrations are never mixed and survive restarts. Tests use `MemorySecrets`.
use super::crypto;
use super::error::AiError;
use serde::{Deserialize, Serialize};
#[cfg(test)]
use std::collections::HashMap;
use std::path::{Path, PathBuf};
#[cfg(test)]
use std::sync::Mutex;

pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> Result<Option<String>, AiError>;
    fn set(&self, account: &str, value: &str) -> Result<(), AiError>;
    #[allow(dead_code)]
    fn delete(&self, account: &str) -> Result<(), AiError>;
}

pub fn keychain_service(identifier: &str) -> String {
    format!("{identifier}.developer-ai.chatgpt")
}

pub struct KeychainSecrets {
    service: String,
}

impl KeychainSecrets {
    pub fn new(identifier: &str) -> Self {
        Self { service: keychain_service(identifier) }
    }

    fn entry(&self, account: &str) -> Result<keyring::Entry, AiError> {
        keyring::Entry::new(&self.service, account).map_err(|_| AiError::detail("unknown", "keychain unavailable"))
    }
}

impl SecretStore for KeychainSecrets {
    fn get(&self, account: &str) -> Result<Option<String>, AiError> {
        match self.entry(account)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(AiError::detail("unknown", "keychain read failed")),
        }
    }

    fn set(&self, account: &str, value: &str) -> Result<(), AiError> {
        self.entry(account)?.set_password(value).map_err(|_| AiError::detail("unknown", "keychain write failed"))
    }

    fn delete(&self, account: &str) -> Result<(), AiError> {
        match self.entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(AiError::detail("unknown", "keychain delete failed")),
        }
    }
}

/// In-memory secrets, for tests only. Never touches the Keychain.
#[cfg(test)]
#[derive(Default)]
pub struct MemorySecrets(pub Mutex<HashMap<String, String>>);

#[cfg(test)]
impl SecretStore for MemorySecrets {
    fn get(&self, account: &str) -> Result<Option<String>, AiError> {
        Ok(self.0.lock().unwrap().get(account).cloned())
    }
    fn set(&self, account: &str, value: &str) -> Result<(), AiError> {
        self.0.lock().unwrap().insert(account.into(), value.into());
        Ok(())
    }
    fn delete(&self, account: &str) -> Result<(), AiError> {
        self.0.lock().unwrap().remove(account);
        Ok(())
    }
}

/// The Keychain record of one registration. Written as a whole, so access token, expiry, scopes and
/// the rotated refresh token always change together.
#[derive(Clone, Serialize, Deserialize, Default)]
pub struct Credential {
    pub email: Option<String>,
    pub issuer: String,
    pub subject: String,
    pub client_id: String,
    pub ext_agent_host_id: String,
    /// Kept after sign-out as the id_token_hint for reauthorization.
    pub id_token: String,
    pub access_token: String,
    pub refresh_token: String,
    pub token_type: String,
    pub expires_at: i64,
    pub scopes: Vec<String>,
    pub saved_at: i64,
}

impl std::fmt::Debug for Credential {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Credential").field("client_id", &self.client_id).field("expires_at", &self.expires_at).finish_non_exhaustive()
    }
}

impl Credential {
    pub fn has_tokens(&self) -> bool {
        !self.refresh_token.is_empty() || !self.access_token.is_empty()
    }
}

pub fn load_credential(secrets: &dyn SecretStore, key: &str) -> Result<Option<Credential>, AiError> {
    match secrets.get(key)? {
        None => Ok(None),
        Some(raw) => serde_json::from_str(&raw).map(Some).map_err(|_| AiError::detail("unknown", "stored sign-in is unreadable")),
    }
}

pub fn save_credential(secrets: &dyn SecretStore, key: &str, credential: &Credential) -> Result<(), AiError> {
    secrets.set(key, &serde_json::to_string(credential).expect("credential serializes"))
}

/// The local account key: one per (client_id, sub) registration. Not a secret, not a token.
pub fn account_key(client_id: &str, sub: &str) -> String {
    format!("acct_{}", &crypto::sha256_hex(format!("{client_id}\n{sub}").as_bytes())[..32])
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AccountMeta {
    pub key: String,
    pub client_id: String,
    pub sub: String,
    pub label: String,
    pub host_id: String,
    pub plan_usage_granted: bool,
    /// The last settled AiConnectionState of this account.
    pub state: String,
    pub verified_at: Option<String>,
    #[serde(default)]
    pub verified_model: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Index {
    pub version: u32,
    /// ext_agent_host_id: generated once for this app on this Mac, opaque.
    pub host_id: String,
    pub accounts: Vec<AccountMeta>,
    pub active: Option<String>,
    pub selected_model: Option<String>,
}

impl Index {
    pub fn path(dir: &Path) -> PathBuf {
        dir.join("chatgpt-accounts.json")
    }

    /// Reads the index, creating it (with a new host id) the first time.
    pub fn load_or_create(dir: &Path) -> Result<Index, AiError> {
        match std::fs::read_to_string(Self::path(dir)) {
            Ok(raw) => serde_json::from_str(&raw).map_err(|_| AiError::detail("unknown", "account index is unreadable")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let index = Index { version: 1, host_id: crypto::host_id(), accounts: vec![], active: None, selected_model: None };
                index.save(dir)?;
                Ok(index)
            }
            Err(_) => Err(AiError::detail("unknown", "account index is unreadable")),
        }
    }

    /// Atomic replace (write a sibling file, then rename).
    pub fn save(&self, dir: &Path) -> Result<(), AiError> {
        let fail = |_| AiError::detail("unknown", "account index write failed");
        std::fs::create_dir_all(dir).map_err(fail)?;
        let path = Self::path(dir);
        let partial = path.with_extension(format!("json.{}.partial", std::process::id()));
        std::fs::write(&partial, serde_json::to_vec_pretty(self).expect("index serializes")).map_err(fail)?;
        std::fs::rename(&partial, &path).map_err(fail)
    }

    pub fn account(&self, key: &str) -> Option<&AccountMeta> {
        self.accounts.iter().find(|a| a.key == key)
    }

    pub fn account_mut(&mut self, key: &str) -> Option<&mut AccountMeta> {
        self.accounts.iter_mut().find(|a| a.key == key)
    }

    pub fn upsert(&mut self, meta: AccountMeta) {
        match self.account_mut(&meta.key) {
            Some(existing) => *existing = meta,
            None => self.accounts.push(meta),
        }
    }
}
