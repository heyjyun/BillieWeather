// iOS side of the billie-speech Tauri plugin: on-device voice input with Apple's Speech
// framework. Conceptually the same engine as ../../macos/BillieSpeech.swift (same states, same
// poll contract), written separately because iOS needs AVAudioSession configuration macOS does
// not, and because the Tauri mobile bridge (Invoke/resolve) replaces the C ABI used on macOS.
// Nothing here is a symlink of the macOS file: keep the two in sync by hand if the contract in
// src/lib.rs (PollResult) changes.
//
// Every recognition request sets `requiresOnDeviceRecognition = true`; `start` refuses with
// "unsupported_platform" rather than silently recognizing through Apple's server-based path.
import AVFoundation
import Foundation
import Speech
import SwiftRs
import Tauri

struct LocaleArgs: Decodable {
  var locale: String?
}

private let terminalStates: Set<String> = ["done", "denied", "unsupported", "error", "cancelled"]

class SpeechPlugin: Plugin {
  private let lock = NSLock()
  private var state = "idle"
  private var interim = ""
  private var finalText: String?
  private var errorCode: String?

  private var engine: AVAudioEngine?
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?

  @objc public func capability(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(LocaleArgs.self)
    let locale = args.locale ?? "en-US"
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)) else {
      let payload: JsonObject = ["available": false]
      invoke.resolve(payload)
      return
    }
    let payload: JsonObject = ["available": recognizer.isAvailable && recognizer.supportsOnDeviceRecognition]
    invoke.resolve(payload)
  }

  @objc public func start(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(LocaleArgs.self)
    let locale = args.locale ?? "en-US"

    lock.lock()
    guard state == "idle" || terminalStates.contains(state) else {
      lock.unlock()
      invoke.reject("already_active")
      return
    }
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)), recognizer.supportsOnDeviceRecognition else {
      state = "unsupported"
      lock.unlock()
      invoke.reject("unsupported_platform")
      return
    }
    state = "listening"
    interim = ""
    finalText = nil
    errorCode = nil
    lock.unlock()
    // Matches the macOS FFI's semantics: resolve immediately ("listening" accepted), and let the
    // async authorization/engine-start outcome show up through poll() instead of this promise.
    invoke.resolve()

    SFSpeechRecognizer.requestAuthorization { [weak self] speechStatus in
      guard let self else { return }
      guard speechStatus == .authorized else { self.finish(state: "denied"); return }
      AVAudioSession.sharedInstance().requestRecordPermission { granted in
        guard granted else { self.finish(state: "denied"); return }
        self.beginListening(recognizer: recognizer)
      }
    }
  }

  @objc public func stop(_ invoke: Invoke) {
    lock.lock()
    let pendingRequest = (state == "listening") ? request : nil
    if state == "listening" { state = "processing" }
    lock.unlock()
    pendingRequest?.endAudio()
    invoke.resolve()
  }

  @objc public func cancel(_ invoke: Invoke) {
    lock.lock()
    let pendingTask = task
    let wasActive = state == "listening" || state == "processing"
    if wasActive { state = "cancelled" }
    lock.unlock()
    if wasActive {
      pendingTask?.cancel()
      teardownAudio()
    }
    invoke.resolve()
  }

  @objc public func poll(_ invoke: Invoke) {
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
    let payload: JsonObject = snapshot.mapValues { Optional($0) }
    invoke.resolve(payload)
  }

  private func finish(state newState: String) {
    lock.lock(); state = newState; lock.unlock()
    teardownAudio()
  }

  private func beginListening(recognizer: SFSpeechRecognizer) {
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setCategory(.record, mode: .measurement, options: .duckOthers)
      try session.setActive(true, options: .notifyOthersOnDeactivation)
    } catch {
      finish(state: "error")
      lock.lock(); errorCode = "audio_session_failed"; lock.unlock()
      return
    }

    let engine = AVAudioEngine()
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.shouldReportPartialResults = true
    request.requiresOnDeviceRecognition = true

    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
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
        if !terminalStates.contains(self.state) {
          self.state = "error"
          self.errorCode = "recognition_failed"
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
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}

@_cdecl("init_plugin_billie_speech")
public func initPlugin() -> Plugin {
  return SpeechPlugin()
}
