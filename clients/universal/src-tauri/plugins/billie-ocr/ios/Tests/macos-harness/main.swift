// macOS harness for the iOS plugin's job logic (OcrPlugin.swift) and BillieVision cancellation (QA D-05).
// Synthetic image only. Prints PASS/FAIL lines. Build and run with run.sh next to this file.
import AppKit
import Foundation

setvbuf(stdout, nil, _IONBF, 0)
var failures = 0
func check(_ name: String, _ ok: Bool, _ detail: String = "") {
  print("\(ok ? "PASS" : "FAIL") \(name) \(detail)")
  if !ok { failures += 1 }
}
func ms(_ start: Date) -> Int { Int(Date().timeIntervalSince(start) * 1000) }
func native(_ r: [String: Any]) -> String? { ((r["errors"] as? [[String: Any]])?.first)?["native"] as? String }

final class Box { let lock = NSLock(); var items: [[String: Any]] = []; var times: [Int] = []
  func add(_ r: [String: Any], _ t: Int) { lock.lock(); items.append(r); times.append(t); lock.unlock() }
  var count: Int { lock.lock(); defer { lock.unlock() }; return items.count } }

let onlyFake = CommandLine.arguments.contains("--fake-only")

// 1. A recognizer that hangs until cancelled (like Vision stuck), to test the plugin logic itself.
print("== step 1: plugin job logic with a hanging recognizer")
let hangingStarts = Box()
let hanging = OcrJobRunner(recognize: { _, _, page, cancellation in
  hangingStarts.add(["page": page], 0)
  let until = Date().addingTimeInterval(60)
  while !cancellation.isCancelled && Date() < until { usleep(2_000) }
  return ["pages": [], "errors": [["page": page, "code": "recognition_failed", "native": "late"]]]
})

do {
  let got = Box(); let start = Date(); let done = DispatchSemaphore(value: 0)
  hanging.start(RecognizeArgs(image: "", page: 1, languages: ["en"], job: "t1", timeoutMs: 1_000)) { got.add($0, ms(start)); done.signal() }
  _ = done.wait(timeout: .now() + 10)
  check("timeout answers ocr_timeout", native(got.items.first ?? [:]) == "ocr_timeout", "after \(got.times.first ?? -1) ms")
  check("timeout within 1.5 s", (got.times.first ?? 99_999) < 1_500)
  usleep(300_000)
  check("timeout answered once (late result dropped)", got.count == 1)
}

do {
  let got = Box(); let start = Date(); let done = DispatchSemaphore(value: 0)
  hanging.start(RecognizeArgs(image: "", page: 2, languages: nil, job: "c1", timeoutMs: 60_000)) { got.add($0, ms(start)); done.signal() }
  usleep(200_000)
  let n = hanging.cancel("other")
  let cancelStart = Date()
  let m = hanging.cancel("c1")
  _ = done.wait(timeout: .now() + 5)
  check("cancel of another id stops nothing", n == 0)
  check("cancel answers cancelled", m == 1 && native(got.items.first ?? [:]) == "cancelled", "in \(ms(cancelStart)) ms")
  let quick = OcrJobRunner(recognize: { _, _, page, _ in ["pages": [["page": page]], "errors": []] })
  let next = Box(); let nextDone = DispatchSemaphore(value: 0)
  quick.start(RecognizeArgs(image: "", page: 3, languages: nil, job: "q", timeoutMs: 5_000)) { next.add($0, 0); nextDone.signal() }
  _ = nextDone.wait(timeout: .now() + 5)
  check("a normal job resolves with its result", (next.items.first?["pages"] as? [Any])?.count == 1)
}

do {
  usleep(300_000) // let the cancelled job's worker return
  let got = Box(); let start = Date(); let all = DispatchSemaphore(value: 0)
  let before = hangingStarts.count
  for i in 0..<6 {
    hanging.start(RecognizeArgs(image: "", page: 10 + i, languages: nil, job: "b\(i)", timeoutMs: 1_000)) { got.add($0, ms(start)); all.signal() }
  }
  for _ in 0..<6 { _ = all.wait(timeout: .now() + 10) }
  let codes = got.items.compactMap(native)
  check("6th concurrent call is ocr_busy", codes.filter { $0 == "ocr_busy" }.count == 1, "\(codes)")
  check("5 others time out at ~1 s", codes.filter { $0 == "ocr_timeout" }.count == 5, "max \(got.times.max() ?? -1) ms")
  usleep(500_000)
  check("queued jobs past their deadline never started", hangingStarts.count - before == 1, "started \(hangingStarts.count - before)")
}

if !onlyFake {
  print("== step 2: real Apple Vision")
  func syntheticPNG(lines: Int) -> Data {
    let width = 2400, height = 60 * lines + 100
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSColor.white.setFill(); NSRect(x: 0, y: 0, width: width, height: height).fill()
    let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 36), .foregroundColor: NSColor.black]
    for i in 0..<lines {
      ("2026-11-\(String(format: "%02d", i % 28 + 1))  SYNTHETIC MERCHANT \(i)  USD \(i * 7).\(i % 100)" as NSString).draw(at: NSPoint(x: 40, y: 40 + 60 * i), withAttributes: attributes)
    }
    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
  }
  let image = syntheticPNG(lines: 60)
  print("   image \(image.count) bytes; first read (may include model warm-up)")
  let start = Date()
  let full = BillieVision.recognize(data: image, languages: ["en-US"], page: 1)
  let fullMs = ms(start)
  let lines = ((full["pages"] as? [[String: Any]])?.first?["lines"] as? [Any])?.count ?? 0
  check("real Vision reads the synthetic page uncancelled", lines > 20, "\(lines) lines in \(fullMs) ms")

  let warmStart = Date()
  _ = BillieVision.recognize(data: image, languages: ["en-US"], page: 1)
  let warmMs = ms(warmStart)
  print("   warm read \(warmMs) ms")
  let token = BillieVisionCancellation()
  let cancelAfter = max(20, warmMs / 4)
  DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(cancelAfter)) { token.cancel() }
  let s2 = Date()
  let cut = BillieVision.recognize(data: image, languages: ["en-US"], page: 1, cancellation: token)
  let cutMs = ms(s2)
  check("cancelled real Vision returns cancelled", native(cut) == "cancelled", "returned \(cutMs) ms (cancel at \(cancelAfter) ms, warm read \(warmMs) ms)")
  check("cancelled real Vision stops early", cutMs < warmMs, "\(cutMs) < \(warmMs)")

  let real = OcrJobRunner()
  let got = Box(); let done = DispatchSemaphore(value: 0); let s3 = Date()
  real.start(RecognizeArgs(image: image.base64EncodedString(), page: 4, languages: ["en-US"], job: "r1", timeoutMs: 60_000)) { got.add($0, ms(s3)); done.signal() }
  usleep(UInt32(cancelAfter * 1000))
  _ = real.cancel("r1")
  _ = done.wait(timeout: .now() + 5)
  check("plugin cancel answers at once with real Vision", native(got.items.first ?? [:]) == "cancelled", "\(got.times.first ?? -1) ms")
  let freed = DispatchSemaphore(value: 0); let after = Box(); let freedStart = Date()
  real.start(RecognizeArgs(image: syntheticPNG(lines: 3).base64EncodedString(), page: 5, languages: ["en-US"], job: "r2", timeoutMs: 60_000)) { after.add($0, ms(freedStart)); freed.signal() }
  _ = freed.wait(timeout: .now() + 60)
  let p = ((after.items.first?["pages"] as? [[String: Any]])?.first?["page"] as? Int)
  check("next job after cancel reads normally", p == 5, "\(after.times.first ?? -1) ms")
}

print(failures == 0 ? "ALL PASS" : "\(failures) FAILED")
exit(failures == 0 ? 0 : 1)
