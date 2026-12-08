#!/bin/sh
# Builds the corpus from its sources, bundles run.ts with the client's esbuild and runs it. No network, no
# database, no model. Arguments are passed to run.ts (see its header).
set -eu
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="${TMPDIR:-/tmp}/billie-nlp-bench.$$"
mkdir -p "$out"
trap 'rm -rf "$out"' EXIT
node "$root/tools/nlp-bench/build-corpus.mjs" >/dev/null
node "$root/tools/nlp-bench/corpus/regional/build.mjs" >/dev/null
"$root/clients/universal/node_modules/.bin/esbuild" "$root/tools/nlp-bench/run.ts" --bundle --platform=node --format=esm \
  --log-level=warning --outfile="$out/run.mjs"
NLP_BENCH_ROOT="$root" node "$out/run.mjs" "$@"
