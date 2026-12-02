#!/usr/bin/env bash
# Read-only inspection of the installed Development app's OCR content. Never launches, modifies or
# re-signs it, and never touches /Applications/BillieWeather.app (Stable).
#   docs/qa/ocr/scripts/inspect-dev-app.sh ["/Applications/BillieWeather Dev.app"]
set -euo pipefail
APP="${1:-/Applications/BillieWeather Dev.app}"
[[ "$APP" == *"BillieWeather.app"* ]] && { echo "refusing to inspect the Stable app" >&2; exit 2; }
BIN="$APP/Contents/MacOS/billieweather"
echo "== bundle"; /usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" -c "Print :CFBundleVersion" "$APP/Contents/Info.plist"
echo "== signature"; codesign -dvv "$APP" 2>&1 | grep -E "Identifier|Signature|TeamIdentifier|flags"
echo "== entitlements (empty = none)"; codesign -d --entitlements - "$APP" 2>&1 | grep -v "^Executable=" || true
echo "== Vision framework linked"; otool -L "$BIN" | grep -E "Vision|ImageIO" || echo "NOT LINKED"
python3 -I - "$BIN" <<'PY'
import re, sys
b = open(sys.argv[1], "rb").read()
def has(s): return len(re.findall(re.escape(s.encode()), b))
print("== worker entry points and commands")
for s in ["--billie-vision-worker", "--billie-vision-prepare", "billie_vision_recognize", "ocr_recognize_image", "ocr_cancel_image", "ocr_prepare", "plugin:billie-ocr"]:
    print(f"  {s}: {has(s)}")
print("== embedded frontend OCR assets (Tauri asset keys)")
for s in ["/ocr/worker.min.js", "/ocr/core/tesseract-core-lstm.wasm.js", "/ocr/core/tesseract-core-simd-lstm.wasm.js", "/ocr/core/tesseract-core-relaxedsimd-lstm.wasm.js",
          "/ocr/lang/eng.traineddata.gz", "/ocr/lang/chi_sim.traineddata.gz", "/ocr/lang/chi_tra.traineddata.gz", "/ocr-sw.js"]:
    print(f"  {s}: {has(s)}")
print("== CSP embedded")
m = re.search(rb"default-src[^\x00]{0,400}?connect-src [^\x00]*?(?=http://localhost:1420|\x00|$)", b)
print("  " + (m.group(0).decode(errors="replace") if m else "NOT FOUND"))
PY
echo "== frontend OCR flag in the deployed dist (ocrFeature chunk)"
DIST=""
for run in "$HOME"/.billieweather-dev/dev-update/runtime/*/; do
  REV="$(cat "$run/REVISION" 2>/dev/null || true)"
  [[ -n "$REV" ]] && grep -qa "$REV" "$BIN" && DIST="$run/clients/universal/dist" && echo "  embedded commit $REV"
done
if [[ -d "$DIST" ]]; then
  for f in "$DIST"/assets/ocrFeature-*.js; do echo "  $(basename "$f"): $(head -c 200 "$f")"; done
  echo "== asset hashes (dist; the binary embeds these files, compressed)"
  (cd "$DIST" && shasum -a 256 ocr/worker.min.js ocr/core/*.js ocr/lang/*.gz)
else
  echo "  no deployed dist matching an embedded commit under ~/.billieweather-dev (cannot read the flag)"
fi
