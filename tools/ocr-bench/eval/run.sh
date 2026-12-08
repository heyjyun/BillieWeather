#!/bin/sh
# OCR product evaluation over the synthetic fixtures. Local only: no network, no model, no OCR engine.
set -eu
root="$(cd "$(dirname "$0")/../../.." && pwd)"
out="$(mktemp -d "${TMPDIR:-/tmp}/billie-ocr-eval.XXXXXX")"
trap 'rm -rf "$out"' EXIT
"$root/clients/universal/node_modules/.bin/esbuild" "$root/tools/ocr-bench/eval/run.ts" --bundle --platform=node --format=esm \
  --log-level=warning --outfile="$out/ocr-eval.mjs"
NLP_BENCH_ROOT="$root" node "$out/ocr-eval.mjs" "$@"
