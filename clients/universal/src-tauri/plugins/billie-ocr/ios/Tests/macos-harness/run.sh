#!/bin/sh
# Builds and runs the macOS harness for the iOS OCR plugin's deadline/cancel logic (QA D-05):
# ios/Sources/OcrPlugin.swift + ocr-apple/BillieVisionOCR.swift, compiled against a stub of Tauri's iOS
# API (Invoke/JsonValue/JSTypes/Channel copied from the tauri crate in ~/.cargo, UIKit import dropped;
# Plugin and SwiftRs stubbed). Step 1 uses a recognizer that hangs until cancelled; step 2 uses real
# Apple Vision on a synthetic image. Needs only the Xcode Command Line Tools; no iOS SDK.
#   sh run.sh            # both steps
#   sh run.sh --fake-only
# Everything is built in a temporary directory that is removed afterwards.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
plugin=$(cd "$here/../../.." && pwd)
srctauri=$(cd "$plugin/../.." && pwd)
version=$(awk '/^name = "tauri"$/{getline; gsub(/version = |"/, ""); print; exit}' "$srctauri/Cargo.lock")
api=$(ls -d "${CARGO_HOME:-$HOME/.cargo}"/registry/src/*/tauri-"$version"/mobile/ios-api/Sources/Tauri 2>/dev/null | head -1)
[ -n "$api" ] || { echo "BLOCKED: tauri $version sources not in the cargo registry"; exit 2; }
work=$(mktemp -d "${TMPDIR:-/tmp}/billie-ocr-ios-harness.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/Tauri" "$work/SwiftRs"
for file in Invoke JsonValue JSTypes Channel; do sed '/^import UIKit/d' "$api/$file.swift" > "$work/Tauri/$file.swift"; done
printf 'import Foundation\nopen class Plugin: NSObject {}\n' > "$work/Tauri/PluginStub.swift"
echo 'public struct SRString {}' > "$work/SwiftRs/SwiftRs.swift"
cd "$work"
swiftc -parse-as-library -emit-module -emit-library -static -module-name SwiftRs SwiftRs/SwiftRs.swift -o libSwiftRs.a
swiftc -parse-as-library -emit-module -emit-library -static -module-name Tauri Tauri/*.swift -o libTauri.a
swiftc -Onone -I . -L . -lTauri -lSwiftRs "$plugin/ios/Sources/OcrPlugin.swift" "$srctauri/ocr-apple/BillieVisionOCR.swift" "$here/main.swift" -o harness 2>&1 | grep -v -e warning -e '^ *|' -e '^$' || true
./harness "$@"
