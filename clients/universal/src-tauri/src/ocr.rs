//! On-device OCR commands. macOS: Apple Vision (ocr-apple/BillieVisionOCR.swift, linked as a
//! static library by build.rs). Other desktop systems have no native engine here: the app uses
//! the bundled Tesseract (WebAssembly) engine instead, so `ocr_capabilities` reports none.
//! Images arrive as raw IPC bytes and the isolated macOS worker receives them on stdin.

use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request};

#[cfg(target_os = "macos")]
mod ane;
#[cfg(target_os = "macos")]
mod preparation;
#[cfg(target_os = "macos")]
mod vision_process;
#[cfg(target_os = "macos")]
pub use vision_process::{run_prepare, run_worker, VisionJobs};
#[cfg(not(target_os = "macos"))]
#[derive(Default)]
pub struct VisionJobs;

/// Larger inputs are refused before decoding (the Swift side also limits pixel count).
const MAX_IMAGE_BYTES: usize = 40 * 1024 * 1024;

#[tauri::command]
pub fn ocr_capabilities() -> Value {
    if cfg!(target_os = "macos") {
        json!({ "engine": "apple-vision", "location": "device" })
    } else {
        json!({ "engine": null })
    }
}

/// Headers: `x-ocr-languages` (comma-separated BCP 47, e.g. "en-US,zh-Hans,zh-Hant") and `x-ocr-page`.
#[tauri::command]
pub async fn ocr_recognize_image(request: Request<'_>, jobs: tauri::State<'_, VisionJobs>) -> Result<Value, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the image as a raw body".into());
    };
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return Err("too_large".into());
    }
    #[cfg(target_os = "macos")]
    {
        let header = |name: &str| request.headers().get(name).and_then(|value| value.to_str().ok());
        let languages = header("x-ocr-languages").unwrap_or("en-US");
        let page = header("x-ocr-page").and_then(|value| value.parse().ok()).unwrap_or(1);
        let job = header("x-ocr-job-id").ok_or("recognition_failed")?;
        if languages.len() > 128 || !languages.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b',') || page < 1 {
            return Err("recognition_failed".into());
        }
        jobs.recognize(job, bytes, languages, page).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = jobs;
        Err("engine_unavailable".into())
    }
}

/// Starts the one-time model preparation (src/ocr/preparation.rs) and returns without waiting.
/// Called when a screen that can read documents opens, so the models are usually ready in time.
#[tauri::command]
pub fn ocr_prepare(jobs: tauri::State<'_, VisionJobs>) {
    #[cfg(target_os = "macos")]
    let _ = jobs.prepare();
    #[cfg(not(target_os = "macos"))]
    let _ = jobs;
}

/// Cheap status for the orchestrator, so it can pass Vision over without a request waiting:
/// `phase` is "idle" (preparation not started), "preparing", "ready" or "failed" ("unavailable" where
/// there is no native engine); `compilerBusy` is true while the system Neural Engine compiler works,
/// when a Vision request would only queue (src/ocr/ane.rs). Starts nothing.
#[tauri::command]
pub async fn ocr_status(jobs: tauri::State<'_, VisionJobs>) -> Result<Value, String> {
    #[cfg(target_os = "macos")]
    {
        let (phase, busy) = jobs.status().await;
        Ok(json!({ "phase": phase, "compilerBusy": busy }))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = jobs;
        Ok(json!({ "phase": "unavailable", "compilerBusy": false }))
    }
}

#[tauri::command]
pub fn ocr_cancel_image(job: &str, jobs: tauri::State<'_, VisionJobs>) {
    #[cfg(target_os = "macos")]
    jobs.cancel(job);
    #[cfg(not(target_os = "macos"))]
    let _ = (job, jobs);
}

#[cfg(target_os = "macos")]
pub fn recognize(bytes: &[u8], languages: &str, page: i32) -> Result<Value, String> {
    use std::ffi::{c_char, CStr, CString};
    extern "C" {
        fn billie_vision_recognize(bytes: *const u8, length: isize, languages: *const c_char, page: i32, out: *mut *mut c_char) -> i32;
        fn billie_vision_free(pointer: *mut c_char);
    }
    let languages = CString::new(languages.replace('\0', "")).map_err(|_| "invalid languages")?;
    let mut out: *mut c_char = std::ptr::null_mut();
    // SAFETY: the pointers are valid for the call; the Swift side copies the bytes and returns a
    // malloc'd NUL-terminated string that is freed with billie_vision_free below.
    let status = unsafe { billie_vision_recognize(bytes.as_ptr(), bytes.len() as isize, languages.as_ptr(), page, &mut out) };
    if status != 0 || out.is_null() {
        return Err("recognition_failed".into());
    }
    let text = unsafe { CStr::from_ptr(out) }.to_string_lossy().into_owned();
    unsafe { billie_vision_free(out) };
    serde_json::from_str(&text).map_err(|_| "recognition_failed".into())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn refuses_oversized_images_from_their_header_without_decoding_them() {
        // 7 KB declaring 10000 x 6000 (60 MP), and 119 bytes declaring 20000 x 16 (wider than 16 384).
        for image in [&include_bytes!("../../test/ocr/oversized-60mp.png")[..], &include_bytes!("../../test/ocr/oversized-side.png")[..]] {
            let started = std::time::Instant::now();
            let result = recognize(image, "en-US", 1).unwrap();
            assert_eq!(result["errors"][0]["code"], "too_large");
            assert!(started.elapsed() < std::time::Duration::from_secs(1), "took {:?}", started.elapsed());
        }
    }

    #[test]
    fn reports_a_truncated_image_as_undecodable_not_as_an_empty_page() {
        // ImageIO decodes a cut file to a partly blank image: the JPEG below read 22 of its 31 lines.
        for image in [&include_bytes!("../../test/ocr-fixtures/us-debit-credit.png")[..], &include_bytes!("../../test/ocr-fixtures/us-signed-amount.jpg")[..]] {
            for cut in [image.len() / 2, image.len() * 7 / 10, image.len() - 1] {
                let result = recognize(&image[..cut], "en-US", 1).unwrap();
                assert_eq!(result["errors"][0]["code"], "decode_failed", "cut at {cut}");
                assert_eq!(result["pages"].as_array().unwrap().len(), 0);
            }
        }
    }

    #[test]
    fn reports_undecodable_input_as_an_error() {
        let result = recognize(b"not an image", "en-US", 1).unwrap();
        assert_eq!(result["errors"][0]["code"], "decode_failed");
        assert_eq!(result["pages"].as_array().unwrap().len(), 0);
    }
}
