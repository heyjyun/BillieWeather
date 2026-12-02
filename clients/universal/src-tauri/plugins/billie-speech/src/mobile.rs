use serde::{de::DeserializeOwned, Deserialize, Serialize};
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::{Error, PollResult, Result};

/// Package of `SpeechPlugin.kt` (must match `namespace` in android/build.gradle.kts).
#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "app.billieweather.speech";

// Symbol exported by `@_cdecl("init_plugin_billie_speech")` in ios/Sources/SpeechPlugin.swift.
#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_billie_speech);

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> Result<BillieSpeech<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin(PLUGIN_IDENTIFIER, "SpeechPlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_billie_speech)?;
    Ok(BillieSpeech(handle))
}

pub struct BillieSpeech<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> Clone for BillieSpeech<R> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

#[derive(Serialize)]
struct LocaleArg<'a> {
    locale: &'a str,
}

#[derive(Deserialize)]
struct CapabilityResult {
    available: bool,
}

impl<R: Runtime> BillieSpeech<R> {
    /// Blocks until the native plugin resolves (fast: a capability check, no recording).
    pub fn capability(&self, locale: &str) -> bool {
        self.0
            .run_mobile_plugin::<CapabilityResult>("capability", LocaleArg { locale })
            .map(|result| result.available)
            .unwrap_or(false)
    }

    pub fn start(&self, locale: &str) -> Result<()> {
        self.0.run_mobile_plugin::<()>("start", LocaleArg { locale }).map_err(Error::from)
    }

    /// Blocks until the native plugin resolves (fast: reads current state, does not wait on audio).
    pub fn poll(&self) -> PollResult {
        self.0
            .run_mobile_plugin::<PollResult>("poll", ())
            .unwrap_or_else(|error| PollResult { state: "error".into(), error: Some(error.to_string()), ..Default::default() })
    }

    pub fn stop(&self) {
        let _ = self.0.run_mobile_plugin::<()>("stop", ());
    }

    pub fn cancel(&self) {
        let _ = self.0.run_mobile_plugin::<()>("cancel", ());
    }
}
