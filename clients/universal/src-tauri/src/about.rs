//! About BillieWeather: what this binary is. Every value is fixed when the app is built (build.rs, scripts/tauri.mjs)
//! or read from its own configuration. Nothing here touches the network, a database, a file or a credential.
use serde_json::{json, Value};

/// Development, Production or an isolated test identifier, from the identifier compiled into this build.
pub fn environment(identifier: &str) -> &'static str {
    match identifier {
        crate::variant::PRODUCTION_IDENTIFIER => "production",
        crate::variant::DEVELOPMENT_IDENTIFIER => "development",
        _ => "test",
    }
}

pub fn describe(identifier: &str, version: &str) -> Value {
    json!({
        "version": version,
        "build": env!("BILLIE_BUILD_NUMBER"),
        "commit": env!("BILLIE_SOURCE_REVISION"),
        "environment": environment(identifier),
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
    })
}

#[tauri::command]
pub fn about_build(app: tauri::AppHandle) -> Value {
    describe(app.config().identifier.as_str(), &app.package_info().version.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn environment_follows_the_compiled_identifier() {
        assert_eq!(environment("com.billieweather.client"), "production");
        assert_eq!(environment("com.billieweather.client.dev"), "development");
        assert_eq!(environment("com.billieweather.diag"), "test");
    }

    #[test]
    fn describes_the_build_without_secrets_or_paths() {
        let about = describe("com.billieweather.client.dev", "0.9.0");
        assert_eq!(about["version"], "0.9.0");
        assert_eq!(about["environment"], "development");
        assert!(about["build"].is_string() && about["commit"].is_string());
        let text = about.to_string();
        for forbidden in ["/Users/", "http", "Library", "key"] {
            assert!(!text.contains(forbidden), "{forbidden} in {text}");
        }
    }
}
