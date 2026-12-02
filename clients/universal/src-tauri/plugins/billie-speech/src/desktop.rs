use serde::de::DeserializeOwned;
use tauri::{plugin::PluginApi, AppHandle, Runtime};

use crate::{Error, PollResult, Result};

pub fn init<R: Runtime, C: DeserializeOwned>(
    app: &AppHandle<R>,
    _api: PluginApi<R, C>,
) -> Result<BillieSpeech<R>> {
    Ok(BillieSpeech(app.clone()))
}

pub struct BillieSpeech<R: Runtime>(#[allow(dead_code)] AppHandle<R>);

impl<R: Runtime> Clone for BillieSpeech<R> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

#[cfg(target_os = "macos")]
mod apple {
    use std::ffi::{c_char, c_int, CString};

    // Exported by ../macos/BillieSpeech.swift (@_cdecl), linked statically by build.rs.
    extern "C" {
        fn billie_speech_capability(locale: *const c_char) -> c_int;
        fn billie_speech_start(locale: *const c_char) -> c_int;
        fn billie_speech_poll(buffer: *mut u8, capacity: c_int) -> c_int;
        fn billie_speech_stop();
        fn billie_speech_cancel();
    }

    /// Generous but bounded: a spoken command or question is at most a few hundred characters.
    const POLL_BUFFER: usize = 8192;

    fn locale_cstring(locale: &str) -> CString {
        CString::new(locale).unwrap_or_else(|_| CString::new("en-US").unwrap())
    }

    pub fn capability(locale: &str) -> bool {
        let locale = locale_cstring(locale);
        unsafe { billie_speech_capability(locale.as_ptr()) == 1 }
    }

    pub fn start(locale: &str) -> super::Result<()> {
        let locale = locale_cstring(locale);
        match unsafe { billie_speech_start(locale.as_ptr()) } {
            0 => Ok(()),
            -1 => Err(super::Error::AlreadyActive),
            -2 => Err(super::Error::Unsupported),
            -3 => Err(super::Error::Native("speech_recognition_restricted".into())),
            code => Err(super::Error::Native(format!("start failed with code {code}"))),
        }
    }

    pub fn poll() -> super::PollResult {
        let mut buffer = vec![0u8; POLL_BUFFER];
        let written = unsafe { billie_speech_poll(buffer.as_mut_ptr(), buffer.len() as c_int) };
        if written < 0 {
            return super::PollResult { state: "error".into(), error: Some("poll_buffer_too_small".into()), ..Default::default() };
        }
        buffer.truncate(written as usize);
        serde_json::from_slice(&buffer).unwrap_or_else(|error| {
            super::PollResult { state: "error".into(), error: Some(format!("poll_decode_failed: {error}")), ..Default::default() }
        })
    }

    pub fn stop() {
        unsafe { billie_speech_stop() }
    }

    pub fn cancel() {
        unsafe { billie_speech_cancel() }
    }
}

impl<R: Runtime> BillieSpeech<R> {
    #[cfg(target_os = "macos")]
    pub fn capability(&self, locale: &str) -> bool {
        apple::capability(locale)
    }

    #[cfg(not(target_os = "macos"))]
    pub fn capability(&self, _locale: &str) -> bool {
        // Windows / Linux: no on-device engine wired up yet (docs/architecture/voice-input.md).
        // The frontend never shows the mic button when this is false; it does not fall back to a
        // cloud speech service to make the button appear everywhere.
        false
    }

    #[cfg(target_os = "macos")]
    pub fn start(&self, locale: &str) -> Result<()> {
        apple::start(locale)
    }

    #[cfg(not(target_os = "macos"))]
    pub fn start(&self, _locale: &str) -> Result<()> {
        Err(Error::Unsupported)
    }

    #[cfg(target_os = "macos")]
    pub fn poll(&self) -> PollResult {
        apple::poll()
    }

    #[cfg(not(target_os = "macos"))]
    pub fn poll(&self) -> PollResult {
        PollResult { state: "unsupported".into(), ..Default::default() }
    }

    #[cfg(target_os = "macos")]
    pub fn stop(&self) {
        apple::stop();
    }

    #[cfg(not(target_os = "macos"))]
    pub fn stop(&self) {}

    #[cfg(target_os = "macos")]
    pub fn cancel(&self) {
        apple::cancel();
    }

    #[cfg(not(target_os = "macos"))]
    pub fn cancel(&self) {}
}

#[cfg(all(test, target_os = "macos"))]
mod apple_tests {
    use super::apple;

    /// Links and calls the real Speech framework FFI end to end — capability() only reads
    /// `SFSpeechRecognizer.supportsOnDeviceRecognition`, so this never opens the microphone or
    /// prompts for permission (forbidden in automated tests; see docs/architecture/voice-input.md).
    #[test]
    fn capability_round_trips_through_the_ffi_boundary_without_panicking() {
        let _ = apple::capability("en-US");
        let _ = apple::capability("not-a-real-locale");
    }

    /// poll() on an idle engine (nothing started) should decode to the "idle" state rather than
    /// erroring, confirming the JSON contract between BillieSpeech.swift and PollResult matches.
    #[test]
    fn poll_without_a_session_reports_idle() {
        let result = apple::poll();
        assert_eq!(result.state, "idle");
    }
}
