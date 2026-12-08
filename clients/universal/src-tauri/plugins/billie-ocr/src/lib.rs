//! On-device OCR for BillieWeather's mobile builds.
//!
//! - Android: ML Kit Text Recognition v2 with the *bundled* Chinese-script model
//!   (`android/src/main/java/app/billieweather/ocr/OcrPlugin.kt`).
//! - iOS: Apple Vision, reusing the shared `ocr-apple/BillieVisionOCR.swift`
//!   (`ios/Sources/OcrPlugin.swift`).
//! - Desktop: the command exists so the frontend can call it unconditionally, but it always
//!   fails with `"unsupported_platform"`; desktop builds use their own engines.
//!
//! The command returns the shared OCR contract (see `packages/finance-core/src/universal/ocr.ts`)
//! unchanged from the native side: per-page problems (`decode_failed`, `too_large`,
//! `recognition_failed`) are reported inside `errors`, not as a rejected promise. A rejected
//! promise means the call itself failed (bad arguments, unsupported platform, plugin bridge).
//!
//! Deadlines and cancellation (QA D-05): the app calls `recognize_job` { image, page, languages, job,
//! timeoutMs } and `cancel` { job }. Neither has a Rust handler: on mobile, Tauri forwards plugin
//! commands without one straight to the native plugin, which enforces the deadline and stops the
//! native work (Android `OcrJobs.kt`, iOS `OcrPlugin.swift`). Their permissions come from `build.rs`.
//! `recognize` below stays for callers without a job id (native default deadline, 25 s).

use serde::{Deserialize, Serialize};
use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Manager, Runtime, State,
};

#[cfg(desktop)]
mod desktop;
#[cfg(mobile)]
mod mobile;

#[cfg(desktop)]
use desktop::BillieOcr;
#[cfg(mobile)]
use mobile::BillieOcr;

/// Arguments of `recognize`, forwarded verbatim to the native plugin.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecognizeRequest {
    /// Base64 (standard alphabet) of the PNG/JPEG bytes of one page.
    pub image: String,
    /// Page number echoed back in `pages[].page` and `errors[].page`.
    pub page: u32,
    /// Requested languages, e.g. `["en", "zh-Hans", "zh-Hant"]`.
    #[serde(default)]
    pub languages: Vec<String>,
}

/// Largest image the plugin accepts, in bytes before base64 (same cap as the desktop adapter, src/ocr.rs).
pub const MAX_IMAGE_BYTES: usize = 40 * 1024 * 1024;
/// Largest base64 string for `MAX_IMAGE_BYTES` (4 characters per 3 bytes, plus padding and slack).
pub const MAX_IMAGE_BASE64: usize = MAX_IMAGE_BYTES / 3 * 4 + 16;

impl RecognizeRequest {
    /// Refuses an empty or oversized payload before it is copied to the native side and decoded
    /// (OCR audit H10: no base64 length check). Content is validated by the native decoder.
    pub fn validate(&self) -> Result<()> {
        if self.image.is_empty() {
            return Err(Error::InvalidRequest("image_empty"));
        }
        if self.image.len() > MAX_IMAGE_BASE64 {
            return Err(Error::InvalidRequest("image_too_large"));
        }
        Ok(())
    }
}

/// Errors of the call itself. Serialized to the frontend as a plain string code.
#[derive(Debug)]
pub enum Error {
    /// Desktop builds: this plugin has no desktop engine.
    UnsupportedPlatform,
    /// The native plugin rejected the call or could not be reached.
    Native(String),
    /// The request was refused before reaching the native plugin.
    InvalidRequest(&'static str),
    /// Plugin setup failed.
    Tauri(tauri::Error),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::UnsupportedPlatform => f.write_str("unsupported_platform"),
            Error::Native(message) => write!(f, "native_error: {message}"),
            Error::InvalidRequest(code) => f.write_str(code),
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

/// Access from Rust: `app.billie_ocr().recognize(request)`.
pub trait BillieOcrExt<R: Runtime> {
    fn billie_ocr(&self) -> &BillieOcr<R>;
}

impl<R: Runtime, T: Manager<R>> BillieOcrExt<R> for T {
    fn billie_ocr(&self) -> &BillieOcr<R> {
        self.state::<BillieOcr<R>>().inner()
    }
}

/// `invoke('plugin:billie-ocr|recognize', { image, page, languages })`
#[tauri::command]
async fn recognize<R: Runtime>(
    // Unused, but it lets the command macro infer `R`.
    _app: AppHandle<R>,
    ocr: State<'_, BillieOcr<R>>,
    image: String,
    page: u32,
    languages: Option<Vec<String>>,
) -> Result<serde_json::Value> {
    let request = RecognizeRequest { image, page, languages: languages.unwrap_or_default() };
    request.validate()?;
    let ocr = ocr.inner().clone();
    // The mobile bridge blocks until the native side resolves; keep it off the async runtime.
    tauri::async_runtime::spawn_blocking(move || ocr.recognize(request))
        .await
        .map_err(|error| Error::Native(format!("worker failed: {error}")))?
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("billie-ocr")
        .invoke_handler(tauri::generate_handler![recognize])
        .setup(|app, api| {
            #[cfg(mobile)]
            let ocr = mobile::init(app, api)?;
            #[cfg(desktop)]
            let ocr = desktop::init(app, api)?;
            app.manage(ocr);
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(image: String) -> RecognizeRequest {
        RecognizeRequest { image, page: 1, languages: vec![] }
    }

    #[test]
    fn accepts_the_largest_encoded_image() {
        let encoded_max = MAX_IMAGE_BYTES.div_ceil(3) * 4;
        assert!(encoded_max <= MAX_IMAGE_BASE64);
        assert!(request("A".repeat(encoded_max)).validate().is_ok());
        assert!(request("QUJD".to_string()).validate().is_ok());
    }

    #[test]
    fn refuses_an_oversized_or_empty_payload_before_decoding() {
        let error = request("A".repeat(MAX_IMAGE_BASE64 + 1)).validate().unwrap_err();
        assert_eq!(error.to_string(), "image_too_large");
        assert_eq!(request(String::new()).validate().unwrap_err().to_string(), "image_empty");
    }
}
