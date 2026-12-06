//! Keeps the BillieWeather sign-in token (never financial data) out of the WebView.
//! macOS/iOS: Keychain. Windows: Credential Manager. Elsewhere (Android, Linux): a file
//! readable only by this app in its private data directory.
//!
//! Each build variant keeps its own sign-in. The keychain service is the bundle identifier
//! (`com.billieweather.client` for the shipped app, exactly the name used before, so existing
//! sign-ins survive updates). Debug builds (`desktop:dev`, `cargo test`) add `.dev`, and QA/beta
//! builds with their own identifier get their own entry, so no variant can read or overwrite
//! the installed app's token.

const ACCOUNT: &str = "session";
/// The remembered accounts of Multi-Account (docs/architecture/multi-account.md §3): one JSON list in its own entry.
const ACCOUNTS: &str = "accounts";
/// At most this many remembered accounts, each token at most `MAX_TOKEN` bytes, each key at most `MAX_KEY`.
pub const MAX_ACCOUNTS: usize = 10;
const MAX_TOKEN: usize = 4096;
const MAX_KEY: usize = 200;

/// The keychain service (desktop/iOS) or token file stem (Android/Linux) for this build.
pub fn service_name(identifier: &str, debug: bool) -> String {
    if debug {
        format!("{identifier}.dev")
    } else {
        identifier.to_string()
    }
}

/// The fallback file for one keychain entry. The shipped `session` file keeps its name; debug builds get `.dev`.
#[cfg_attr(any(target_os = "macos", target_os = "ios", target_os = "windows"), allow(dead_code))]
fn file_name(account: &str, debug: bool) -> String {
    let (stem, ext) = if account == ACCOUNT { ("session", "token") } else { (account, "json") };
    if debug { format!("{stem}.dev.{ext}") } else { format!("{stem}.{ext}") }
}

fn current_service(app: &tauri::AppHandle) -> String {
    service_name(&app.config().identifier, cfg!(debug_assertions))
}

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows"))]
mod store {
    use super::current_service;

    fn entry(app: &tauri::AppHandle, account: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(&current_service(app), account).map_err(|_| "keychain unavailable".to_string())
    }

    pub fn load(app: &tauri::AppHandle, account: &str) -> Result<Option<String>, String> {
        match entry(app, account)?.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("keychain read failed".into()),
        }
    }

    pub fn save(app: &tauri::AppHandle, account: &str, token: &str) -> Result<(), String> {
        entry(app, account)?.set_password(token).map_err(|_| "keychain write failed".into())
    }

    pub fn clear(app: &tauri::AppHandle, account: &str) -> Result<(), String> {
        match entry(app, account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("keychain delete failed".into()),
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "windows")))]
mod store {
    use std::path::PathBuf;
    use tauri::Manager;

    /// The data directory is already per identifier; debug builds also use their own file.
    fn path(app: &tauri::AppHandle, account: &str) -> Result<PathBuf, String> {
        let dir = app.path().app_data_dir().map_err(|_| "no data directory".to_string())?;
        std::fs::create_dir_all(&dir).map_err(|_| "no data directory".to_string())?;
        Ok(dir.join(super::file_name(account, cfg!(debug_assertions))))
    }

    pub fn load(app: &tauri::AppHandle, account: &str) -> Result<Option<String>, String> {
        match std::fs::read_to_string(path(app, account)?) {
            Ok(token) => Ok(Some(token)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err("session read failed".into()),
        }
    }

    pub fn save(app: &tauri::AppHandle, account: &str, token: &str) -> Result<(), String> {
        super::write_private(&path(app, account)?, token).map_err(|_| "session write failed".to_string())
    }

    pub fn clear(app: &tauri::AppHandle, account: &str) -> Result<(), String> {
        match std::fs::remove_file(path(app, account)?) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("session delete failed".into()),
        }
    }
}

/// Writes `contents` to `path` so that no other account can ever read it: the bytes go to a new file
/// in the same folder that is created with mode 0600 (on Unix) and is then renamed over `path`. There is
/// no moment at which the token sits in a file with the umask's permissions, and a crash leaves either the
/// old token or the new one, never half of one. Used for the token file on Android and Linux.
#[cfg_attr(any(target_os = "macos", target_os = "ios", target_os = "windows"), allow(dead_code))]
fn write_private(path: &std::path::Path, contents: &str) -> std::io::Result<()> {
    use std::io::Write;
    let name = path.file_name().ok_or_else(|| std::io::Error::other("no file name"))?.to_string_lossy().into_owned();
    let partial = path.with_file_name(format!(".{name}.{}.partial", std::process::id()));
    let _ = std::fs::remove_file(&partial);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let result = (|| {
        let mut file = options.open(&partial)?;
        file.write_all(contents.as_bytes())?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&partial, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    result
}

#[tauri::command]
pub fn session_load(app: tauri::AppHandle) -> Result<Option<String>, String> {
    store::load(&app, ACCOUNT)
}

#[tauri::command]
pub fn session_save(app: tauri::AppHandle, token: String) -> Result<(), String> {
    if token.is_empty() || token.len() > MAX_TOKEN {
        return Err("invalid token".into());
    }
    store::save(&app, ACCOUNT, &token)
}

#[tauri::command]
pub fn session_clear(app: tauri::AppHandle) -> Result<(), String> {
    store::clear(&app, ACCOUNT)
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq)]
pub struct RememberedAccount {
    pub key: String,
    pub token: String,
}

/// Rejects anything the app would never write: too many entries, empty or oversized keys and tokens,
/// duplicate keys. Nothing from the web view reaches the keychain unchecked.
fn validate_accounts(accounts: &[RememberedAccount]) -> Result<(), String> {
    if accounts.len() > MAX_ACCOUNTS {
        return Err("too many accounts".into());
    }
    let mut seen = std::collections::HashSet::new();
    for item in accounts {
        if item.token.is_empty() || item.token.len() > MAX_TOKEN {
            return Err("invalid token".into());
        }
        if item.key.is_empty() || item.key.len() > MAX_KEY || item.key.chars().any(|c| c.is_control()) {
            return Err("invalid key".into());
        }
        if !seen.insert(item.key.as_str()) {
            return Err("duplicate account".into());
        }
    }
    Ok(())
}

/// Parses what is stored. A damaged or hand-edited entry reads as "nothing remembered" rather than failing sign-in.
fn parse_accounts(raw: &str) -> Vec<RememberedAccount> {
    match serde_json::from_str::<Vec<RememberedAccount>>(raw) {
        Ok(list) if validate_accounts(&list).is_ok() => list,
        _ => Vec::new(),
    }
}

#[tauri::command]
pub fn session_accounts_load(app: tauri::AppHandle) -> Result<Vec<RememberedAccount>, String> {
    Ok(store::load(&app, ACCOUNTS)?.map(|raw| parse_accounts(&raw)).unwrap_or_default())
}

#[tauri::command]
pub fn session_accounts_save(app: tauri::AppHandle, accounts: Vec<RememberedAccount>) -> Result<(), String> {
    validate_accounts(&accounts)?;
    if accounts.is_empty() {
        return store::clear(&app, ACCOUNTS);
    }
    let raw = serde_json::to_string(&accounts).map_err(|_| "invalid accounts".to_string())?;
    store::save(&app, ACCOUNTS, &raw)
}

#[tauri::command]
pub fn session_accounts_clear(app: tauri::AppHandle) -> Result<(), String> {
    store::clear(&app, ACCOUNTS)
}

#[cfg(test)]
mod tests {
    use super::{file_name, parse_accounts, service_name, validate_accounts, write_private, RememberedAccount, MAX_ACCOUNTS};

    const PRODUCTION: &str = "com.billieweather.client";

    #[test]
    fn shipped_app_keeps_the_existing_keychain_entry() {
        // Changing this would sign every existing user out after an update.
        assert_eq!(service_name(PRODUCTION, false), "com.billieweather.client");
    }

    #[test]
    fn debug_builds_never_use_the_shipped_entry() {
        assert_eq!(service_name(PRODUCTION, true), "com.billieweather.client.dev");
        assert_ne!(service_name(PRODUCTION, true), service_name(PRODUCTION, false));
    }

    #[test]
    fn other_variants_get_their_own_entry() {
        for variant in ["com.billieweather.qa", "com.billieweather.beta"] {
            assert_eq!(service_name(variant, false), variant);
            assert_ne!(service_name(variant, false), PRODUCTION);
            assert_ne!(service_name(variant, true), PRODUCTION);
        }
    }

    #[test]
    fn tests_run_as_a_debug_build() {
        // `cargo test` compiles with debug assertions, so tests can only reach `.dev` entries.
        assert!(cfg!(debug_assertions));
    }

    fn item(key: &str, token: &str) -> RememberedAccount {
        RememberedAccount { key: key.into(), token: token.into() }
    }

    #[test]
    fn accounts_entry_follows_the_same_stable_and_dev_separation() {
        // The `accounts` entry lives under the same service as `session`, so Dev can never reach Stable's list.
        assert_eq!(service_name(PRODUCTION, true), "com.billieweather.client.dev");
        assert_eq!(file_name("session", false), "session.token");
        assert_eq!(file_name("session", true), "session.dev.token");
        assert_eq!(file_name("accounts", false), "accounts.json");
        assert_eq!(file_name("accounts", true), "accounts.dev.json");
    }

    #[test]
    fn accounts_validation_accepts_a_normal_list_and_the_limit() {
        assert!(validate_accounts(&[]).is_ok());
        let full: Vec<_> = (0..MAX_ACCOUNTS).map(|n| item(&format!("id:{n}"), "bwa_x")).collect();
        assert!(validate_accounts(&full).is_ok());
    }

    #[test]
    fn accounts_validation_refuses_bad_input() {
        let over: Vec<_> = (0..=MAX_ACCOUNTS).map(|n| item(&format!("id:{n}"), "bwa_x")).collect();
        assert!(validate_accounts(&over).is_err());
        assert!(validate_accounts(&[item("id:1", "")]).is_err());
        assert!(validate_accounts(&[item("id:1", &"t".repeat(4097))]).is_err());
        assert!(validate_accounts(&[item("id:1", &"t".repeat(4096))]).is_ok());
        assert!(validate_accounts(&[item("", "bwa_x")]).is_err());
        assert!(validate_accounts(&[item(&"k".repeat(201), "bwa_x")]).is_err());
        assert!(validate_accounts(&[item("id:1\n2", "bwa_x")]).is_err());
        assert!(validate_accounts(&[item("id:1", "bwa_a"), item("id:1", "bwa_b")]).is_err());
    }

    #[test]
    fn a_damaged_accounts_entry_reads_as_empty() {
        assert!(parse_accounts("not json").is_empty());
        assert!(parse_accounts("[{\"key\":\"id:1\"}]").is_empty());
        assert!(parse_accounts("[{\"key\":\"id:1\",\"token\":\"\"}]").is_empty());
        assert_eq!(parse_accounts("[{\"key\":\"id:1\",\"token\":\"bwa_x\"}]"), vec![item("id:1", "bwa_x")]);
    }

    #[cfg(unix)]
    #[test]
    fn the_token_file_is_private_and_replaced_whole() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("billie-session-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("session.token");
        // An older version could leave a world-readable file behind; it is replaced, not reused.
        std::fs::write(&path, "old").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        write_private(&path, "bwa_synthetic-token").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "bwa_synthetic-token");
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        let leftovers: Vec<_> = std::fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).filter(|n| n != "session.token").collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
        // A failed write leaves the previous token in place.
        assert!(write_private(&dir.join("missing").join("session.token"), "x").is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "bwa_synthetic-token");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
