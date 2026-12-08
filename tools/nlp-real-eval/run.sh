#!/bin/sh
# Bundles eval.ts with the client's esbuild and runs it. Local only: no network, no database, no model.
# Arguments are passed to eval.ts (see REAL-DATA.md).
set -eu
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="$(mktemp -d "${TMPDIR:-/tmp}/billie-real-eval.XXXXXX")"
trap 'rm -rf "$out"' EXIT
"$root/clients/universal/node_modules/.bin/esbuild" "$root/tools/nlp-real-eval/eval.ts" --bundle --platform=node --format=esm \
  --log-level=warning --outfile="$out/eval.mjs"
NLP_BENCH_ROOT="$root" node "$out/eval.mjs" "$@"
