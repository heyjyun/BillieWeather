#!/bin/sh
# Extended evaluation over the synthetic dev/validation corpora (never the sealed split). Local only, no network, no model.
set -eu
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="$(mktemp -d "${TMPDIR:-/tmp}/billie-synth-eval.XXXXXX")"
trap 'rm -rf "$out"' EXIT
"$root/clients/universal/node_modules/.bin/esbuild" "$root/tools/nlp-real-eval/synth-eval.ts" --bundle --platform=node --format=esm \
  --log-level=warning --outfile="$out/synth-eval.mjs"
NLP_BENCH_ROOT="$root" node "$out/synth-eval.mjs" "$@"
