// On-device voice input with Apple's Speech framework, for macOS (linked into the Tauri app as a
// static library, see build.rs) and reused conceptually by iOS (its own copy lives in
// ios/Sources/SpeechPlugin.swift, through the Tauri mobile plugin bridge instead of this C ABI).
//
// Privacy: every recognition request below sets `requiresOnDeviceRecognition = true`. If the
// requested locale's on-device model is not installed, `start` refuses with "unsupported" rather
// than silently recognizing through Apple's server-based path — see docs/architecture/voice-input.md
// "Why on-device is enforced, not assumed". No audio is written to disk anywhere in this file.
//
// Threading: everything (audio engine, recognition task, state) is guarded by one lock. The Rust
// side never calls in concurrently (the plugin's own `ACTIVE` guard in src/lib.rs ensures that),
// but the recognition task's own completion handler runs on a background queue Apple controls, so
// the lock still matters for correctness between that callback and the poll()/stop()/cancel() calls.
import AVFoundation
import Foundation
import Speech

private let terminalStates: Set<String> = ["done", "denied", "error", "cancelled"]

final class BillieSpeechEngine {
    static let shared = BillieSpeechEngine()

    private let lock = NSLock()
    private var state = "idle"
    private var interim = ""
    private var finalText: String?
    private var errorCode: String?

    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?

    private init() {}

    func capability(locale: String) -> Bool {
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)) else { return false }
        return recognizer.isAvailable && recognizer.supportsOnDeviceRecognition
    }

    /// Returns 0 (started), -1 (a session is already running), -2 (no on-device model for this
    /// locale) or -3 (speech recognition is restricted for this app/user, e.g. by an MDM profile).
    func start(locale: String) -> Int32 {
        lock.lock()
        guard state == "idle" || terminalStates.contains(state) else { lock.unlock(); return -1 }
        guard SFSpeechRecognizer.authorizationStatus() != .restricted else { lock.unlock(); return -3 }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)), recognizer.supportsOnDeviceRecognition else {
            state = "unsupported"
            lock.unlock()
            return -2
        }
        state = "listening"
        interim = ""
        finalText = nil
        errorCode = nil
        lock.unlock()

        SFSpeechRecognizer.requestAuthorization { [weak self] speechStatus in
            guard let self else { return }
            guard speechStatus == .authorized else { self.fail(state: "denied"); return }
            AVCaptureDevice.requestAccess(for: .audio) { granted in
                guard granted else { self.fail(state: "denied"); return }
                self.beginListening(recognizer: recognizer)
            }
        }
        return 0
    }

    /// Ends audio input; the recognizer finalizes whatever it already heard (same effect as the
    /// person tapping the mic a second time, or the engine's own silence detection).
    func stop() {
        lock.lock()
        let pendingRequest = (state == "listening") ? request : nil
        if state == "listening" { state = "processing" }
        lock.unlock()
        pendingRequest?.endAudio()
    }

    /// Discards everything in progress; no result is ever reported for a cancelled session.
    func cancel() {
        lock.lock()
        let pendingTask = task
        let wasActive = state == "listening" || state == "processing"
        if wasActive { state = "cancelled" }
        lock.unlock()
        if wasActive {
            pendingTask?.cancel()
            teardownAudio()
        }
    }

    /// One snapshot of {state, interim, final, error} as a JSON object, UTF-8. Reaching a terminal
    /// state resets the engine to "idle" as a side effect, so the next start() is a fresh session.
    func poll() -> String {
        lock.lock()
        var snapshot: [String: Any] = ["state": state, "interim": interim]
        if let finalText { snapshot["final"] = finalText }
        if let errorCode { snapshot["error"] = errorCode }
        if terminalStates.contains(state) {
            state = "idle"
            interim = ""
            finalText = nil
            errorCode = nil
        }
        lock.unlock()
        // Only concrete String values above: always representable, so this cannot fail in practice.
        guard let data = try? JSONSerialization.data(withJSONObject: snapshot) else { return "{\"state\":\"error\",\"error\":\"encode_failed\"}" }
        return String(data: data, encoding: .utf8) ?? "{\"state\":\"error\",\"error\":\"encode_failed\"}"
    }

    private func fail(state newState: String) {
        lock.lock(); state = newState; lock.unlock()
        teardownAudio()
    }

    private func beginListening(recognizer: SFSpeechRecognizer) {
        let engine = AVAudioEngine()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = true

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        // installTap(onBus:) is deprecated in very recent macOS SDKs in favor of an async tap
        // sequence, but build.rs targets macOS 13 (the first release that reliably reports
        // supportsOnDeviceRecognition); the async replacement needs a much newer minimum OS.
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            lock.lock(); state = "error"; errorCode = "audio_engine_failed"; lock.unlock()
            return
        }

        lock.lock()
        self.engine = engine
        self.request = request
        lock.unlock()

        let task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            guard let self else { return }
            self.lock.lock()
            if let result {
                self.interim = result.bestTranscription.formattedString
                if result.isFinal {
                    self.finalText = self.interim
                    self.state = "done"
                }
            }
            if let error {
                // SFSpeechRecognizer reports a cancelled task as an error too; only surface the
                // ones that are not a cancellation this engine itself requested.
                let alreadyTerminal = terminalStates.contains(self.state)
                if !alreadyTerminal {
                    self.state = "error"
                    self.errorCode = describeError(error)
                }
            }
            let done = terminalStates.contains(self.state)
            self.lock.unlock()
            if done { self.teardownAudio() }
        }
        lock.lock(); self.task = task; lock.unlock()
    }

    private func teardownAudio() {
        lock.lock()
        let activeEngine = engine
        engine = nil
        request = nil
        task = nil
        lock.unlock()
        activeEngine?.inputNode.removeTap(onBus: 0)
        activeEngine?.stop()
    }
}

private func describeError(_ error: Error) -> String {
    let nsError = error as NSError
    // SFSpeechRecognizerErrorDomain code 1 ("no speech detected") is the common case of someone
    // tapping the mic and then not speaking; everything else is reported generically.
    if nsError.domain == "kAFAssistantErrorDomain" || nsError.domain.contains("Speech") {
        return "recognition_failed"
    }
    return "recognition_failed"
}

// MARK: - C ABI consumed by ../src/desktop.rs. Fixed-size buffer in, length out: no allocation
// crosses the Rust/Swift boundary in either direction.

@_cdecl("billie_speech_capability")
public func billie_speech_capability(_ localePtr: UnsafePointer<CChar>?) -> Int32 {
    let locale = localePtr.flatMap { String(validatingUTF8: $0) } ?? "en-US"
    return BillieSpeechEngine.shared.capability(locale: locale) ? 1 : 0
}

@_cdecl("billie_speech_start")
public func billie_speech_start(_ localePtr: UnsafePointer<CChar>?) -> Int32 {
    let locale = localePtr.flatMap { String(validatingUTF8: $0) } ?? "en-US"
    return BillieSpeechEngine.shared.start(locale: locale)
}

@_cdecl("billie_speech_poll")
public func billie_speech_poll(_ buffer: UnsafeMutablePointer<UInt8>?, _ capacity: Int32) -> Int32 {
    guard let buffer, capacity > 1 else { return -1 }
    let bytes = Array(BillieSpeechEngine.shared.poll().utf8)
    let written = min(bytes.count, Int(capacity) - 1)
    for index in 0..<written { buffer[index] = bytes[index] }
    buffer[written] = 0
    return Int32(written)
}

@_cdecl("billie_speech_stop")
public func billie_speech_stop() {
    BillieSpeechEngine.shared.stop()
}

@_cdecl("billie_speech_cancel")
public func billie_speech_cancel() {
    BillieSpeechEngine.shared.cancel()
}
