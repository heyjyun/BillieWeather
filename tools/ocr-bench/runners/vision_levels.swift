// Apple Vision with an explicit recognition level (accurate | fast), for the H5 multi-engine harness.
// Same request settings as the app (usesLanguageCorrection = false), no orientation probing.
//   billie-vision-levels-cli <accurate|fast> <languages comma-separated> <image>...
// Prints one OcrResult-shaped JSON line per image (pixels, origin top-left).
import Foundation
import Vision
import CoreGraphics
import ImageIO

let args = CommandLine.arguments
guard args.count >= 4 else { FileHandle.standardError.write("usage: <accurate|fast> <langs> <image>...\n".data(using: .utf8)!); exit(2) }
let level: VNRequestTextRecognitionLevel = args[1] == "fast" ? .fast : .accurate
let langs = args[2].split(separator: ",").map(String.init)

func el(_ text: String, _ conf: Double, _ b: CGRect, _ w: Double, _ h: Double) -> [String: Any] {
    ["text": text, "confidence": conf, "x": Double(b.minX) * w, "y": (1 - Double(b.maxY)) * h, "width": Double(b.width) * w, "height": Double(b.height) * h]
}
let os = ProcessInfo.processInfo.operatingSystemVersion
for (i, path) in args.dropFirst(3).enumerated() {
    var out: [String: Any] = ["engine": ["id": "apple-vision-\(args[1])", "version": "VNRecognizeTextRequest; OS \(os.majorVersion).\(os.minorVersion).\(os.patchVersion)"], "languages": langs, "unsupported": [String](), "errors": [[String: Any]]()]
    guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        out["pages"] = [[String: Any]](); out["errors"] = [["page": i + 1, "code": "decode_failed", "message": "unreadable"]]
        print(String(data: try! JSONSerialization.data(withJSONObject: out), encoding: .utf8)!); continue
    }
    let w = Double(image.width), h = Double(image.height)
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = level
    req.usesLanguageCorrection = false
    // the fast level supports fewer languages: keep only those it accepts
    let supported = (try? req.supportedRecognitionLanguages()) ?? []
    let use = langs.filter { l in supported.contains { $0 == l || $0.hasPrefix(l) } }
    if !use.isEmpty { req.recognitionLanguages = use }
    var lines: [[String: Any]] = []
    do {
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([req])
        for o in req.results ?? [] {
            guard let c = o.topCandidates(1).first else { continue }
            var words: [[String: Any]] = []
            let s = c.string
            var idx = s.startIndex
            while idx < s.endIndex {
                if s[idx] == " " { idx = s.index(after: idx); continue }
                var e = idx
                while e < s.endIndex && s[e] != " " { e = s.index(after: e) }
                if let r = try? c.boundingBox(for: idx..<e) { words.append(el(String(s[idx..<e]), Double(c.confidence), r.boundingBox, w, h)) }
                idx = e
            }
            var line = el(s, Double(c.confidence), o.boundingBox, w, h)
            line["words"] = words
            lines.append(line)
        }
    } catch { out["errors"] = [["page": i + 1, "code": "recognition_failed", "message": "\(error)"]] }
    out["pages"] = [["page": i + 1, "width": w, "height": h, "rotation": 0, "lines": lines]]
    out["languagesUsed"] = use
    print(String(data: try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]), encoding: .utf8)!)
}
