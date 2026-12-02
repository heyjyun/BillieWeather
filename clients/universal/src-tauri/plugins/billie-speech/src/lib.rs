//! On-device voice input for BillieWeather's NLP Command Bar, Ask Billie and similar free-text
//! fields (see clients/universal/src/services/voice/voiceInputService.ts, the one consumer of
//! this plugin).
//!
//! - macOS: Apple's Speech framework, in-process (`macos/BillieSpeech.swift`, linked as a static
//!   library — see build.rs — and called through `desktop.rs`'s C FFI).
//! - iOS / Android: the same contract through Tauri's mobile plugin bridge (`mobile.rs`,
//!   `ios/Sources/SpeechPlugin.swift`, `android/.../SpeechPlugin.kt`).
//! - Windows / Linux: whisper.cpp, entirely local (`desktop/whisper_engine.rs`), English only,
//!   model fetched on demand rather than bundled (see docs/architecture/voice-input.md).
//!
//! Every platform speaks the same small contract: `capability(locale)` (a yes/no check, no side
//! effects), `start(locale)` (begins listening), `poll()` (one snapshot of where the session is:
//! state, interim text, final text, error), `stop()` (ends audio, finalizes whatever was heard —
//! "I'm done talking, use that"), `cancel()` (discards everything, no result). The frontend never
//! calls `poll` directly: `start` spawns a loop in this crate that polls every 150ms and re-emits
//! each snapshot as the `billie-speech:event` app event, until a terminal state is reached.
//!
//! Only one session may exist at a time (one physical microphone, one native engine instance):
//! `start` refuses with `Error::AlreadyActive` while the guard below is set.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Emitter, Manager, Runtime, State,
};

#[cfg(desktop)]
mod desktop;
#[cfg(mobile)]
mod mobile;

#[cfg(desktop)]
use desktop::BillieSpeech;
#[cfg(mobile)]
use mobile::BillieSpeech;

/// Event name the frontend listens for (voiceInputService.ts): one `PollResult` per tick.
pub const EVENT: &str = "billie-speech:event";

/// One snapshot of a session, identical across every platform's native side.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PollResult {
    /// "listening" | "processing" | "done" | "denied" | "unsupported" | "error" | "cancelled" | "idle"
    pub state: String,
    #[serde(default)]
    pub interim: String,
    #[serde(rename = "final", default)]
    pub final_text: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

impl PollResult {
    fn terminal(&self) -> bool {
        matches!(self.state.as_str(), "done" | "denied" | "unsupported" | "error" | "cancelled")
    }
}

#[derive(Debug)]
pub enum Error {
    /// A session is already listening somewhere in the app.
    AlreadyActive,
    /// No on-device model for the requested locale, or the platform has no backend at all.
    Unsupported,
    /// The native plugin rejected the call, could not be reached, or returned something this
    /// crate could not parse.
    Native(String),
    Tauri(tauri::Error),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::AlreadyActive => f.write_str("already_active"),
            Error::Unsupported => f.write_str("unsupported_platform"),
            Error::Native(message) => write!(f, "native_error: {message}"),
            Error::Tauri(error) => write!(f, "tauri_error: {error}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<tauri::Error> for Error {
    fn from(error: tauri::Error) -> Self {
        Error::Tauri(error)
    }
}

#[cfg(mobile)]
impl From<tauri::plugin::mobile::PluginInvokeError> for Error {
    fn from(error: tauri::plugin::mobile::PluginInvokeError) -> Self {
        Error::Native(error.to_string())
    }
}

impl Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// Only one recognition session across the whole app; guards every platform's native side the
/// same way (the frontend also enforces this itself — see voiceInputService.ts — this is the
/// backstop for any other caller of the plugin).
static ACTIVE: AtomicBool = AtomicBool::new(false);

const POLL_INTERVAL: Duration = Duration::from_millis(150);

/// Access from Rust, if ever needed outside a command: `app.billie_speech()`.
pub trait BillieSpeechExt<R: Runtime> {
    fn billie_speech(&self) -> &BillieSpeech<R>;
}

impl<R: Runtime, T: Manager<R>> BillieSpeechExt<R> for T {
    fn billie_speech(&self) -> &BillieSpeech<R> {
        self.state::<BillieSpeech<R>>().inner()
    }
}

/// `invoke('plugin:billie-speech|capability', { locale })`: a yes/no check, no side effects.
#[tauri::command]
async fn capability<R: Runtime>(
    // Unused, but it lets the command macro infer `R` (same as billie-ocr's `recognize`).
    _app: AppHandle<R>,
    speech: State<'_, BillieSpeech<R>>,
    locale: Option<String>,
) -> Result<bool> {
    let locale = locale.unwrap_or_else(|| "en-US".into());
    let speech = speech.inner().clone();
    tauri::async_runtime::spawn_blocking(move || speech.capability(&locale))
        .await
        .map_err(|error| Error::Native(format!("capability worker failed: {error}")))
}

/// `invoke('plugin:billie-speech|start', { locale })`: begins listening and starts this crate's
/// own poll loop, which re-emits `EVENT` until a terminal state (see `PollResult::terminal`).
#[tauri::command]
async fn start<R: Runtime>(app: AppHandle<R>, speech: State<'_, BillieSpeech<R>>, locale: Option<String>) -> Result<()> {
    if ACTIVE.swap(true, Ordering::SeqCst) {
        return Err(Error::AlreadyActive);
    }
    let locale = locale.unwrap_or_else(|| "en-US".into());
    let started = {
        let speech = speech.inner().clone();
        tauri::async_runtime::spawn_blocking(move || speech.start(&locale))
            .await
            .map_err(|error| Error::Native(format!("start worker failed: {error}")))?
    };
    if let Err(error) = started {
        ACTIVE.store(false, Ordering::SeqCst);
        return Err(error);
    }

    let speech = speech.inner().clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(POLL_INTERVAL).await;
            let speech = speech.clone();
            let result = tauri::async_runtime::spawn_blocking(move || speech.poll())
                .await
                .unwrap_or_else(|error| PollResult { state: "error".into(), error: Some(format!("poll worker failed: {error}")), ..Default::default() });
            let terminal = result.terminal();
            let _ = app.emit(EVENT, &result);
            if terminal {
                ACTIVE.store(false, Ordering::SeqCst);
                break;
            }
        }
    });
    Ok(())
}

/// `invoke('plugin:billie-speech|stop')`: ends audio input; the native side finalizes whatever it
/// already heard. A no-op if nothing is listening.
#[tauri::command]
async fn stop<R: Runtime>(_app: AppHandle<R>, speech: State<'_, BillieSpeech<R>>) -> Result<()> {
    let speech = speech.inner().clone();
    tauri::async_runtime::spawn_blocking(move || speech.stop())
        .await
        .map_err(|error| Error::Native(format!("stop worker failed: {error}")))
}

/// `invoke('plugin:billie-speech|cancel')`: discards the in-progress session; no result is
/// reported for it. A no-op if nothing is listening.
#[tauri::command]
async fn cancel<R: Runtime>(_app: AppHandle<R>, speech: State<'_, BillieSpeech<R>>) -> Result<()> {
    ACTIVE.store(false, Ordering::SeqCst);
    let speech = speech.inner().clone();
    tauri::async_runtime::spawn_blocking(move || speech.cancel())
        .await
        .map_err(|error| Error::Native(format!("cancel worker failed: {error}")))
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("billie-speech")
        .invoke_handler(tauri::generate_handler![capability, start, stop, cancel])
        .setup(|app, api| {
            #[cfg(mobile)]
            let speech = mobile::init(app, api)?;
            #[cfg(desktop)]
            let speech = desktop::init(app, api)?;
            app.manage(speech);
            Ok(())
        })
        .build()
}
