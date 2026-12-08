// iOS side of the billie-ocr Tauri plugin. The recognition itself is the shared Apple Vision
// implementation in BillieVisionOCR.swift (a symlink to src-tauri/ocr-apple/BillieVisionOCR.swift),
// which already produces the BillieWeather OCR contract; this file only bridges it to Tauri.
// Everything runs on-device; nothing is sent anywhere.
//
// Deadlines and cancellation (QA D-05): every call has a deadline (`timeoutMs`, default 25 s, clamped
// to 1–120 s, counted from its arrival) and an optional `job` id. At the deadline, or on `cancel`, the
// caller is answered at once with the page error (`native` "ocr_timeout" / "cancelled") and the running
// Vision request is cancelled (`VNRequest.cancel()` through BillieVisionCancellation), so the serial
// queue moves on instead of finishing work nobody waits for. A job whose deadline passed while it
// waited never starts. At most `maxWaiting` calls wait; more are answered "ocr_busy".
// Commands: `recognize` (no job, default deadline), `recognizeJob` and `cancel`; the last two have no
// Rust handler and reach this class directly (Tauri forwards unknown plugin commands on mobile).
import Foundation
import SwiftRs
import Tauri

struct RecognizeArgs: Decodable {
  /// Base64 of the PNG/JPEG bytes.
  let image: String
  var page: Int?
  var languages: [String]?
  /// Caller's id for this call, so `cancel` can stop exactly it.
  var job: String?
  /// Deadline in milliseconds from the moment the call arrives.
  var timeoutMs: Double?
}

struct CancelArgs: Decodable {
  /// The job to stop; nil stops every job of this plugin.
  var job: String?
}

enum OcrJobLimits {
  static let defaultTimeoutMs = 25_000.0
  static let minTimeoutMs = 1_000.0
  static let maxTimeoutMs = 120_000.0
  static let maxWaiting = 4
  /// Base64 length of the largest accepted image (40 MB), checked before decoding.
  static let maxBase64Length = 40 * 1024 * 1024 / 3 * 4 + 16

  static func clamp(_ requested: Double?) -> Double {
    min(max(requested ?? defaultTimeoutMs, minTimeoutMs), maxTimeoutMs)
  }
}

/// One recognition, answered exactly once: by the worker, the deadline, `cancel` or admission.
final class OcrJob {
  let id: String?
  let page: Int
  let cancellation = BillieVisionCancellation()
  private let lock = NSLock()
  private var settled = false
  private let deliver: ([String: Any]) -> Void

  init(id: String?, page: Int, deliver: @escaping ([String: Any]) -> Void) {
    self.id = id
    self.page = page
    self.deliver = deliver
  }

  var isSettled: Bool {
    lock.lock(); defer { lock.unlock() }
    return settled
  }

  /// False when the job was already answered.
  @discardableResult
  func settle(_ payload: [String: Any]) -> Bool {
    lock.lock()
    if settled { lock.unlock(); return false }
    settled = true
    lock.unlock()
    deliver(payload)
    return true
  }

  /// Answers with a page error and cancels the running Vision request.
  @discardableResult
  func stop(code: String, native: String, message: String) -> Bool {
    let answered = settle(OcrJob.failure(page: page, code: code, native: native, message: message))
    cancellation.cancel()
    return answered
  }

  static func failure(page: Int, code: String, native: String, message: String) -> [String: Any] {
    [
      "engine": ["id": "apple-vision", "version": "unknown"],
      "languages": [String](),
      "pages": [Any](),
      "errors": [["page": page, "code": code, "message": message, "native": native]],
      "unsupported": [String](),
    ]
  }
}

/// The plugin logic without Tauri types, so it can be exercised by a macOS test harness.
final class OcrJobRunner {
  private let queue = DispatchQueue(label: "app.billieweather.ocr", qos: .userInitiated)
  private let lock = NSLock()
  private var jobs: [ObjectIdentifier: OcrJob] = [:]
  private var waiting = 0
  private let recognize: (Data, [String], Int, BillieVisionCancellation) -> [String: Any]

  init(recognize: @escaping (Data, [String], Int, BillieVisionCancellation) -> [String: Any] = { data, languages, page, cancellation in
    BillieVision.recognize(data: data, languages: languages, page: page, cancellation: cancellation)
  }) {
    self.recognize = recognize
  }

  func start(_ args: RecognizeArgs, deliver: @escaping ([String: Any]) -> Void) {
    let page = args.page ?? 0
    let job = OcrJob(id: args.job, page: page, deliver: deliver)
    if args.image.utf8.count > OcrJobLimits.maxBase64Length {
      _ = job.settle(OcrJob.failure(page: page, code: "too_large", native: "image_base64_too_large", message: "The image is too large."))
      return
    }
    lock.lock()
    if waiting >= OcrJobLimits.maxWaiting + 1 { // one running + maxWaiting queued
      lock.unlock()
      job.stop(code: "engine_unavailable", native: "ocr_busy", message: "Text recognition is busy.")
      return
    }
    waiting += 1
    jobs[ObjectIdentifier(job)] = job
    lock.unlock()

    let timeout = OcrJobLimits.clamp(args.timeoutMs)
    DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + .milliseconds(Int(timeout))) { [weak self] in
      if job.stop(code: "recognition_failed", native: "ocr_timeout", message: "Text recognition took too long.") { self?.forget(job) }
    }
    queue.async { [weak self] in
      defer { self?.finish(job) }
      // Answered already (deadline passed while waiting, or cancelled): never start it.
      if job.isSettled { return }
      // Invalid base64 becomes empty data, which BillieVision reports as "decode_failed" in the
      // contract's `errors` (same shape as every other per-page failure).
      let data = Data(base64Encoded: args.image, options: .ignoreUnknownCharacters) ?? Data()
      let result = self?.recognize(data, args.languages ?? [], page, job.cancellation) ?? [:]
      job.settle(result)
    }
  }

  /// Stops the job with this id, or every job when `id` is nil. Returns how many were answered.
  func cancel(_ id: String?) -> Int {
    lock.lock()
    let matching = jobs.values.filter { id == nil || $0.id == id }
    lock.unlock()
    return matching.filter { $0.stop(code: "cancelled", native: "cancelled", message: "Cancelled.") }.count
  }

  private func forget(_ job: OcrJob) {
    lock.lock(); defer { lock.unlock() }
    jobs.removeValue(forKey: ObjectIdentifier(job))
  }

  private func finish(_ job: OcrJob) {
    lock.lock(); defer { lock.unlock() }
    jobs.removeValue(forKey: ObjectIdentifier(job))
    waiting -= 1
  }
}

class OcrPlugin: Plugin {
  private let runner = OcrJobRunner()

  /// Kept for callers that send no job id or deadline: the defaults apply.
  @objc public func recognize(_ invoke: Invoke) throws {
    try start(invoke)
  }

  /// `plugin:billie-ocr|recognize_job` { image, page, languages, job, timeoutMs }.
  @objc public func recognizeJob(_ invoke: Invoke) throws {
    try start(invoke)
  }

  /// `plugin:billie-ocr|cancel` { job }: answers the job with `cancelled` and cancels its Vision request.
  @objc public func cancel(_ invoke: Invoke) throws {
    let args = (try? invoke.parseArgs(CancelArgs.self)) ?? CancelArgs()
    let payload: JsonObject = ["cancelled": runner.cancel(args.job)]
    invoke.resolve(payload)
  }

  private func start(_ invoke: Invoke) throws {
    // A decoding failure throws, and Tauri rejects the call (invalid arguments).
    let args = try invoke.parseArgs(RecognizeArgs.self)
    runner.start(args) { result in
      let payload: JsonObject = result.mapValues { Optional($0) }
      invoke.resolve(payload)
    }
  }
}

@_cdecl("init_plugin_billie_ocr")
public func initPlugin() -> Plugin {
  return OcrPlugin()
}
