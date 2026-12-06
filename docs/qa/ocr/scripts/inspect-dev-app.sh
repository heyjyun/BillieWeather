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
  # Tesseract assets ship only when the build's engine list includes tesseract/browser (F1, 4c98cfef).
  if compgen -G "$DIST/ocr/core/*.js" >/dev/null; then
    (cd "$DIST" && shasum -a 256 ocr/worker.min.js ocr/core/*.js ocr/lang/*.gz)
  else
    echo "  tesseract: not shipped in this build (expected when the engine list excludes it)"
  fi
  echo "== ONNX assets: dist manifest and models.lock.json (Stage F, D-04/D-23)"
  python3 -I - "$DIST" "$(dirname "$0")/../../../../clients/universal/src/services/ocr/onnx/models/models.lock.json" <<'PY2'
import base64, hashlib, json, os, sys
dist, lockp = sys.argv[1], sys.argv[2]
mp = os.path.join(dist, "ocr/manifest.json")
if not os.path.exists(mp):
    print("  no ocr/manifest.json (ONNX not shipped)"); sys.exit(0)
man = json.load(open(mp))["files"]
lock = json.load(open(lockp))["files"] if os.path.exists(lockp) else {}
bad = 0
for key, sri in sorted(man.items()):
    if not key.startswith("ocr/onnx/"):
        continue
    raw = hashlib.sha256(open(os.path.join(dist, key), "rb").read()).digest()
    in_manifest = "sha256-" + base64.b64encode(raw).decode() == sri
    entry = lock.get(os.path.basename(key))
    in_lock = "n/a (runtime file)" if entry is None else ("match" if entry["sha256"] == raw.hex() else "MISMATCH")
    bad += (not in_manifest) or in_lock == "MISMATCH"
    print(f"  {key}: manifest {'match' if in_manifest else 'MISMATCH'}, lock {in_lock}")
sys.exit(1 if bad else 0)
PY2
else
  echo "  no deployed dist matching an embedded commit under ~/.billieweather-dev (cannot read the flag)"
fi
