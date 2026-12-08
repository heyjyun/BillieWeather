#!/bin/sh
# Bundles the H9 scripts (esbuild binary from clients/universal, no install). Output: h9/build/ (gitignored via tools/ocr-bench/.gitignore "build/").
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
LAB=$(cd "$HERE/.." && pwd)
ESBUILD="$LAB/../../clients/universal/node_modules/.bin/esbuild"
mkdir -p "$HERE/build"
for f in bench lifecycle cancel dump; do
  [ -f "$HERE/$f.ts" ] && "$ESBUILD" "$HERE/$f.ts" --bundle --platform=node --format=esm --target=node22 \
    --external:onnxruntime-node --external:onnxruntime-web --external:pngjs --external:jpeg-js \
    --outfile="$HERE/build/$f.mjs" --log-level=warning
done
# the product Worker handler with a lab hook for the native runtime (same as bench/build_runners.sh perf target), for the product-path reference arm
"$ESBUILD" "$LAB/runners/perf.ts" --bundle --platform=node --format=esm --target=node22 \
  --alias:@ocr-onnx="$LAB/../../clients/universal/src/services/ocr/onnx" \
  --external:onnxruntime-node --external:onnxruntime-web --external:pngjs --external:jpeg-js \
  --outfile="$HERE/build/perf-runner.mjs" --log-level=warning
echo built: $(ls "$HERE/build")
