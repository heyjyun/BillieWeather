#!/bin/sh
# Bundles the Node runners with the esbuild binary that clients/universal already has (no install).
# Output: build/*.mjs (gitignored). build/node_modules links to clients/universal/node_modules so
# that tesseract.js resolves exactly the app's copy; lab packages resolve from tools/ocr-bench/node_modules.
set -eu
HERE=$(cd "$(dirname "$0")/.." && pwd)
UNI="$HERE/../../clients/universal"
ESBUILD="$UNI/node_modules/.bin/esbuild"
mkdir -p "$HERE/build"
ln -sfn "$UNI/node_modules" "$HERE/build/node_modules"
cd "$HERE"
"$ESBUILD" runners/tesseract.ts --bundle --platform=node --format=esm --target=node22 \
  --external:tesseract.js --external:pngjs --external:jpeg-js \
  --alias:@billie/finance-core=../../packages/finance-core/src/index.ts --alias:@billie/shared-types=../../packages/shared-types/src/index.ts \
  --outfile=build/tesseract-runner.mjs --log-level=warning
# pngjs/jpeg-js live in the lab's node_modules: expose them next to the app's modules via NODE_PATH-free symlinks
for m in pngjs jpeg-js; do ln -sfn "$HERE/node_modules/$m" "$HERE/build/lab_$m"; done
sed -i '' -e 's#from "pngjs"#from "./lab_pngjs/lib/png.js"#' -e 's#from "jpeg-js"#from "./lab_jpeg-js/index.js"#' build/tesseract-runner.mjs
if [ -f runners/onnx.ts ]; then
  "$ESBUILD" runners/onnx.ts --bundle --platform=node --format=esm --target=node22 \
    --external:onnxruntime-node --external:onnxruntime-web --external:pngjs --external:jpeg-js \
    --outfile=onnx/onnx-runner.mjs --log-level=warning
fi
if [ -f runners/product.ts ]; then
  "$ESBUILD" runners/product.ts --bundle --platform=node --format=esm --target=node22 \
    --external:onnxruntime-node --external:onnxruntime-web --external:pngjs --external:jpeg-js \
    --outfile=onnx/product-runner.mjs --log-level=warning
fi
if [ -f runners/perf.ts ]; then
  # Latency/resource runner (bench/perf.py). OCR_PERF_SRC: another copy of src/services/ocr/onnx (e.g. a
  # `git archive` of the baseline commit, with its clients/universal/node_modules symlinked) and
  # OCR_PERF_OUT: its bundle, so two pipeline versions can be measured in paired, rotated arms.
  PERF_SRC=${OCR_PERF_SRC:-$UNI/src/services/ocr/onnx}
  "$ESBUILD" runners/perf.ts --bundle --platform=node --format=esm --target=node22 \
    --alias:@ocr-onnx="$PERF_SRC" \
    --external:onnxruntime-node --external:onnxruntime-web --external:pngjs --external:jpeg-js \
    --outfile="${OCR_PERF_OUT:-onnx/perf-runner.mjs}" --log-level=warning
fi
echo "built: $(ls build/*.mjs onnx/*.mjs 2>/dev/null | tr '\n' ' ')"
