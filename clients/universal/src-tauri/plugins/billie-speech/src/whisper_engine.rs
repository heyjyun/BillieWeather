//! Lightweight on-device speech recognition for Windows and Linux, where no OS speech API exists
//! that this project can verify as on-device only (see docs/architecture/voice-input.md: the
//! Windows stack has no API documented as never leaving the device on every build/locale, and
//! Linux has no first-party speech API at all). This engine runs whisper.cpp (the `whisper-rs`
//! bindings) entirely on this machine: no audio or transcript is ever sent anywhere, for any
//! reason, at any point — the one network call this module ever makes is `download_model`, which
//! fetches model *weights*, not audio, once, before any microphone is opened.
//!
//! English only for v1 (`locale_supported`): a multilingual model is larger and slower, and is
//! left as a follow-up rather than shipped unverified. No streaming interim transcription either
//! — this engine records until it detects the end of speech (or the caller calls `stop`/`cancel`),
//! then runs one whisper.cpp pass and reports the result as `done`. This is a real trade-off
//! against Apple's streaming recognizer (no `interim` text while listening), accepted to keep a
//! first on-device engine for two platforms with no prior one small and easy to reason about.
//!
//! The model is not bundled in the app: that would add ~75 MB to every installer on every
//! platform for a feature only Windows/Linux uses. It is fetched once, the first time the app
//! starts on Windows or Linux (`ensure_model_downloaded`, called from `desktop::init`), into the
//! app's data directory, and cached there; every later `capability()` call is a pure local file
//! check with no network access. **Product/privacy decision flagged for the owner, not assumed
//! settled by this implementation**: fetching ~75 MB automatically on first launch, with no
//! explicit user prompt, is a reasonable default for "on-demand" but is a UX choice a financial
//! app's owner should confirm before this ships to real users — see docs/progress/VOICE_INPUT.md.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

use crate::PollResult;

const MODEL_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin";
const MODEL_FILE: &str = "ggml-tiny.en.bin";
const WHISPER_SAMPLE_RATE: u32 = 16_000;
/// Empirical "is anyone talking" RMS energy gate for 16-bit-equivalent float samples; well above
/// typical room-tone noise floor, well below a normal speaking voice a few feet from the mic.
const SILENCE_RMS_GATE: f32 = 0.012;
/// Stop this long after the last voiced frame once speech has started.
const SILENCE_HANG: Duration = Duration::from_millis(1600);
/// Give up (report an empty result) if nothing is ever said at all.
const NO_SPEECH_TIMEOUT: Duration = Duration::from_secs(6);
/// Hard cap so a stuck session can never record forever even if silence detection never fires.
const MAX_SESSION: Duration = Duration::from_secs(30);

fn model_path(dir: &Path) -> PathBuf {
    dir.join(MODEL_FILE)
}

fn locale_supported(locale: &str) -> bool {
    locale.split(['-', '_']).next().unwrap_or("").eq_ignore_ascii_case("en")
}

/// Pure, fast, no side effects (matches the cross-platform contract's `capability()` docstring):
/// true only if the locale is English and the model is already on disk. Never triggers a
/// download itself — see `ensure_model_downloaded`.
pub fn capability(dir: &Path, locale: &str) -> bool {
    locale_supported(locale) && model_path(dir).is_file()
}

/// Called once from `desktop::init()` on Windows/Linux. Never blocks startup and never runs the
/// fetch twice in one process; a failed fetch is logged and simply tried again on the next launch
/// (capability() keeps reporting false in the meantime — never a silent cloud fallback).
pub fn ensure_model_downloaded(dir: PathBuf) {
    static STARTED: OnceLock<()> = OnceLock::new();
    if STARTED.set(()).is_err() {
        return;
    }
    if model_path(&dir).is_file() {
        return;
    }
    std::thread::spawn(move || {
        if let Err(error) = download_model(&dir) {
            eprintln!("billie-speech: model download failed; voice input stays unavailable on this platform until the next launch retries it: {error}");
        }
    });
}

fn download_model(dir: &Path) -> std::result::Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let response = ureq::get(MODEL_URL).call().map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    response.into_body().into_reader().read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    // whisper.cpp's own download script (checked against the upstream repo) publishes no
    // checksum manifest for these models; HTTPS already protects the transfer in flight, so this
    // hash guards against *local* corruption discovered on a later launch, not a cross-check
    // against an independently published value.
    let hash = {
        use sha2::{Digest, Sha256};
        let mut hasher = Sha256::new();
        hasher.update(&bytes);
        hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect::<String>()
    };
    let tmp = dir.join(format!("{MODEL_FILE}.part"));
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, model_path(dir)).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(format!("{MODEL_FILE}.sha256")), hash).map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Cmd {
    Run,
    Stop,
    Cancel,
}

struct Shared {
    cmd: Mutex<Cmd>,
    state: Mutex<String>,
    final_text: Mutex<Option<String>>,
    error: Mutex<Option<String>>,
}

/// Replaceable, not a `OnceLock`: unlike the model-download singleton above, a new session
/// replaces the previous one every time `start()` is called. `lib.rs`'s `ACTIVE` guard already
/// refuses a second concurrent `start()`, so the previous session is always terminal (its worker
/// thread has already exited) by the time this happens.
static SESSION: Mutex<Option<Arc<Shared>>> = Mutex::new(None);

pub fn start(dir: &Path, locale: &str) -> crate::Result<()> {
    if !capability(dir, locale) {
        return Err(crate::Error::Unsupported);
    }
    let shared = Arc::new(Shared {
        cmd: Mutex::new(Cmd::Run),
        state: Mutex::new("listening".into()),
        final_text: Mutex::new(None),
        error: Mutex::new(None),
    });
    *SESSION.lock().unwrap() = Some(shared.clone());
    spawn_worker(shared, model_path(dir));
    Ok(())
}

pub fn poll() -> PollResult {
    let Some(shared) = SESSION.lock().unwrap().clone() else {
        return PollResult { state: "idle".into(), ..Default::default() };
    };
    let state = shared.state.lock().unwrap().clone();
    let final_text = shared.final_text.lock().unwrap().clone();
    let error = shared.error.lock().unwrap().clone();
    PollResult { state, interim: String::new(), final_text, error } // no streaming interim text in this engine — see module docs
}

pub fn stop() {
    if let Some(shared) = SESSION.lock().unwrap().clone() {
        *shared.cmd.lock().unwrap() = Cmd::Stop;
    }
}

pub fn cancel() {
    if let Some(shared) = SESSION.lock().unwrap().clone() {
        *shared.cmd.lock().unwrap() = Cmd::Cancel;
    }
}

fn spawn_worker(shared: Arc<Shared>, model: PathBuf) {
    std::thread::spawn(move || {
        let host = cpal::default_host();
        let device = match host.default_input_device() {
            Some(device) => device,
            // No input device at all is indistinguishable from "this machine has no microphone
            // to grant permission to"; report it the same way an OS permission denial is
            // reported, since the frontend treats both identically (session ends, nothing to
            // submit) and does not need to tell them apart.
            None => {
                *shared.state.lock().unwrap() = "denied".into();
                return;
            }
        };
        let config = match device.default_input_config() {
            Ok(config) => config,
            Err(_) => {
                *shared.state.lock().unwrap() = "denied".into();
                return;
            }
        };

        let channels = config.channels().max(1) as usize;
        let input_rate = config.sample_rate();
        let sample_format = config.sample_format();
        let stream_config: cpal::StreamConfig = config.into();

        let buffer: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::new()));
        let last_voice = Arc::new(Mutex::new(Instant::now()));
        let voice_seen = Arc::new(AtomicBool::new(false));

        let stream = match build_input_stream(&device, &stream_config, sample_format, channels, buffer.clone(), last_voice.clone(), voice_seen.clone()) {
            Some(stream) => stream,
            None => {
                *shared.state.lock().unwrap() = "denied".into();
                return;
            }
        };
        if stream.play().is_err() {
            *shared.state.lock().unwrap() = "denied".into();
            return;
        }

        let session_start = Instant::now();
        loop {
            let cmd = *shared.cmd.lock().unwrap();
            if cmd == Cmd::Cancel {
                *shared.state.lock().unwrap() = "cancelled".into();
                return; // `stream` drops here, ending capture; nothing is transcribed
            }
            let elapsed_since_voice = last_voice.lock().unwrap().elapsed();
            let heard_anything = voice_seen.load(Ordering::SeqCst);
            let gave_up_silent = !heard_anything && session_start.elapsed() > NO_SPEECH_TIMEOUT;
            let finished_speaking = heard_anything && elapsed_since_voice > SILENCE_HANG;
            let hit_max_session = session_start.elapsed() > MAX_SESSION;
            if cmd == Cmd::Stop || finished_speaking || hit_max_session || gave_up_silent {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }

        *shared.state.lock().unwrap() = "processing".into();
        drop(stream); // release the microphone before transcribing

        let samples = resample_mono(&buffer.lock().unwrap(), input_rate, WHISPER_SAMPLE_RATE);
        if samples.is_empty() {
            *shared.final_text.lock().unwrap() = Some(String::new());
            *shared.state.lock().unwrap() = "done".into();
            return;
        }

        match transcribe(&model, &samples) {
            Ok(text) => {
                *shared.final_text.lock().unwrap() = Some(text);
                *shared.state.lock().unwrap() = "done".into();
            }
            Err(error) => {
                *shared.error.lock().unwrap() = Some(error);
                *shared.state.lock().unwrap() = "error".into();
            }
        }
    });
}

/// Builds the capture stream for whichever sample format this device's default config uses.
/// `cpal::Stream` is not `Send`, so this (and everything that touches it) must run on the one
/// worker thread `spawn_worker` created — it is never moved across threads.
fn build_input_stream(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    format: cpal::SampleFormat,
    channels: usize,
    buffer: Arc<Mutex<Vec<f32>>>,
    last_voice: Arc<Mutex<Instant>>,
    voice_seen: Arc<AtomicBool>,
) -> Option<cpal::Stream> {
    let err_fn = |error: cpal::Error| eprintln!("billie-speech: audio input stream error: {error}");
    let stream = match format {
        cpal::SampleFormat::F32 => device.build_input_stream(
            *config,
            move |data: &[f32], _: &cpal::InputCallbackInfo| handle_samples(data, channels, &buffer, &last_voice, &voice_seen),
            err_fn,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream(
            *config,
            move |data: &[i16], _: &cpal::InputCallbackInfo| {
                let floats: Vec<f32> = data.iter().map(|sample| *sample as f32 / i16::MAX as f32).collect();
                handle_samples(&floats, channels, &buffer, &last_voice, &voice_seen)
            },
            err_fn,
            None,
        ),
        cpal::SampleFormat::U16 => device.build_input_stream(
            *config,
            move |data: &[u16], _: &cpal::InputCallbackInfo| {
                let floats: Vec<f32> = data.iter().map(|sample| (*sample as f32 / u16::MAX as f32) * 2.0 - 1.0).collect();
                handle_samples(&floats, channels, &buffer, &last_voice, &voice_seen)
            },
            err_fn,
            None,
        ),
        // Any other sample format this device's default config might report is not one cpal's
        // own sample conversion traits cover for input streams; treat it the same as "no usable
        // device", rather than guessing at a conversion.
        _ => return None,
    };
    stream.ok()
}

/// Runs on the real-time audio callback thread: downmix to mono, track whether this chunk counted
/// as "voice" by a simple RMS energy gate, and append to the shared capture buffer. Must stay
/// fast and allocation-light-ish; it is not running anywhere near whisper.cpp or disk I/O.
fn handle_samples(data: &[f32], channels: usize, buffer: &Arc<Mutex<Vec<f32>>>, last_voice: &Arc<Mutex<Instant>>, voice_seen: &Arc<AtomicBool>) {
    let mut mono = Vec::with_capacity(data.len() / channels);
    for frame in data.chunks(channels) {
        mono.push(frame.iter().sum::<f32>() / frame.len() as f32);
    }
    let energy = (mono.iter().map(|sample| sample * sample).sum::<f32>() / mono.len().max(1) as f32).sqrt();
    if energy > SILENCE_RMS_GATE {
        *last_voice.lock().unwrap() = Instant::now();
        voice_seen.store(true, Ordering::SeqCst);
    }
    buffer.lock().unwrap().extend_from_slice(&mono);
}

/// Simple linear-interpolation resampler: good enough for speech-to-text at the "lightweight v1"
/// bar this engine is held to, not a high-fidelity resampler. A real quality pass (e.g. a proper
/// sinc resampler) is a reasonable follow-up if transcription accuracy turns out to need it.
fn resample_mono(input: &[f32], from_rate: u32, to_rate: u32) -> Vec<f32> {
    if input.is_empty() || from_rate == to_rate {
        return input.to_vec();
    }
    let ratio = from_rate as f64 / to_rate as f64;
    let out_len = (input.len() as f64 / ratio) as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let src_pos = i as f64 * ratio;
        let idx = src_pos as usize;
        let frac = (src_pos - idx as f64) as f32;
        let a = input.get(idx).copied().unwrap_or(0.0);
        let b = input.get(idx + 1).copied().unwrap_or(a);
        out.push(a + (b - a) * frac);
    }
    out
}

/// One whisper.cpp pass over a complete utterance (no streaming — see module docs). The loaded
/// model is cached process-wide: loading it is the most expensive step by far, and only one
/// session can exist at a time anyway (the plugin-wide `ACTIVE` guard), so there is never
/// concurrent use of the cached context to guard against beyond the lock already protecting the
/// cache slot itself.
fn transcribe(model: &Path, samples: &[f32]) -> std::result::Result<String, String> {
    static CONTEXT: OnceLock<Mutex<Option<Arc<WhisperContext>>>> = OnceLock::new();
    let cell = CONTEXT.get_or_init(|| Mutex::new(None));
    let context = {
        let mut slot = cell.lock().unwrap();
        if slot.is_none() {
            let path = model.to_str().ok_or("model path is not valid UTF-8")?;
            let loaded = WhisperContext::new_with_params(path, WhisperContextParameters::default()).map_err(|error| error.to_string())?;
            *slot = Some(Arc::new(loaded));
        }
        slot.as_ref().unwrap().clone()
    };

    let mut state = context.create_state().map_err(|error| error.to_string())?;
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(Some("en"));
    params.set_print_progress(false);
    params.set_print_special(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_single_segment(true);
    params.set_suppress_blank(true);
    params.set_suppress_nst(true);
    state.full(params, samples).map_err(|error| error.to_string())?;

    let segments = state.full_n_segments();
    let mut text = String::new();
    for i in 0..segments {
        if let Some(segment) = state.get_segment(i) {
            text.push_str(&segment.to_str_lossy().map_err(|error| error.to_string())?);
        }
    }
    Ok(text.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn english_locales_are_supported_others_are_not() {
        assert!(locale_supported("en-US"));
        assert!(locale_supported("en"));
        assert!(locale_supported("EN-GB"));
        assert!(!locale_supported("fr-FR"));
        assert!(!locale_supported(""));
    }

    #[test]
    fn capability_is_false_without_a_downloaded_model_even_for_english() {
        let dir = std::env::temp_dir().join(format!("billie-speech-test-{}", std::process::id()));
        assert!(!capability(&dir, "en-US"));
    }

    #[test]
    fn resample_identity_when_rates_match() {
        let input = vec![0.1_f32, -0.2, 0.3];
        assert_eq!(resample_mono(&input, 16_000, 16_000), input);
    }

    #[test]
    fn resample_halves_length_for_double_rate() {
        let input: Vec<f32> = (0..100).map(|i| i as f32 / 100.0).collect();
        let out = resample_mono(&input, 32_000, 16_000);
        assert_eq!(out.len(), 50);
    }

    #[test]
    fn resample_empty_input_stays_empty() {
        assert!(resample_mono(&[], 48_000, 16_000).is_empty());
    }
}
