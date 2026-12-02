#!/usr/bin/env bash
# Agent 6 OCR acceptance run against COMMITTED code (never the working tree):
#   docs/qa/ocr/scripts/run-acceptance.sh [<commit>] [--suite=baseline|acceptance|all] [--harness-from-checkout] [--only=<file filter>]...
# - exports only the paths the suites read (git archive) into $TMPDIR, reuses node_modules by symlink,
#   runs the suites, writes logs + the measurement report to $OUT (default $TMPDIR/billie-ocr-qa-<sha>),
#   and deletes the export. Stops if free disk is under 4 GB.
# - "baseline": the default universal Vitest suite (it includes the real-engine OCR suites).
# - "acceptance": clients/universal/test/ocr-acceptance (*.accept.ts) with its own vitest config.
# Optional env: BILLIE_QA_APP_BINARY (cargo-built app binary for appWorker.accept.ts),
#               BILLIE_QA_CHROMIUM (Chromium executable; otherwise a cached Playwright headless shell).
set -euo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
COMMIT=HEAD; SUITE=all; HARNESS_FROM_CHECKOUT=0; FILES=()
for arg in "$@"; do
  case "$arg" in
    --suite=*) SUITE="${arg#--suite=}" ;;
    --harness-from-checkout) HARNESS_FROM_CHECKOUT=1 ;;
    --only=*) FILES+=("${arg#--only=}") ;;
    -*) echo "unknown option $arg" >&2; exit 2 ;;
    *) COMMIT="$arg" ;;
  esac
done
SHA="$(git -C "$ROOT" rev-parse "$COMMIT")"
free_kb="$(df -k "${TMPDIR:-/tmp}" | awk 'NR==2 {print $4}')"
if (( free_kb < 4 * 1024 * 1024 )); then echo "Less than 4 GB free; not exporting." >&2; exit 1; fi
OUT="${OUT:-${TMPDIR:-/tmp}/billie-ocr-qa-${SHA:0:12}}"; mkdir -p "$OUT"
EXPORT="$(mktemp -d "${TMPDIR:-/tmp}/billie-ocr-qa-export.XXXXXX")"
trap 'rm -rf "$EXPORT"' EXIT
# Paths the client suites read (clients, packages, and the Rails-side files a few tests compare against).
git -C "$ROOT" archive "$SHA" clients/universal packages public app config ops test/fixtures docs/design | tar -x -C "$EXPORT"
ln -s "$ROOT/node_modules" "$EXPORT/node_modules"
ln -s "$ROOT/clients/universal/node_modules" "$EXPORT/clients/universal/node_modules"
if (( HARNESS_FROM_CHECKOUT )); then
  rm -rf "$EXPORT/clients/universal/test/ocr-acceptance"
  cp -R "$ROOT/clients/universal/test/ocr-acceptance" "$EXPORT/clients/universal/test/"
fi
echo "commit $SHA" | tee "$OUT/commit.txt"
cd "$EXPORT/clients/universal"
status=0
if [[ "$SUITE" == baseline || "$SUITE" == all ]]; then
  npx vitest run --maxWorkers=2 >"$OUT/vitest-default.log" 2>&1 || status=1
  grep -E "Test Files|Tests  " "$OUT/vitest-default.log" || true
  grep -E "test/ocr/" "$OUT/vitest-default.log" | grep -E "^ (✓|❯|↓|×)" || true
fi
if [[ "$SUITE" == acceptance || "$SUITE" == all ]]; then
  if [[ ! -d test/ocr-acceptance ]]; then echo "harness not in $SHA (use --harness-from-checkout)" >&2; exit 1; fi
  BILLIE_QA_REPORT="$OUT/measurements.txt" npx vitest run --config test/ocr-acceptance/vitest.config.ts --maxWorkers=2 ${FILES[@]+"${FILES[@]}"} >"$OUT/vitest-acceptance.log" 2>&1 || status=1
  grep -E "Test Files|Tests  " "$OUT/vitest-acceptance.log" || true
  grep -E "^ +(✓|×) " "$OUT/vitest-acceptance.log" | sed 's/^ *//' || true
fi
# Nothing may be left running.
left="$(pgrep -fl -- '--billie-vision-|billie-vision-cli|chrome-headless-shell|pw_run' | grep -vE ' (/bin/)?(zsh|bash|sh) ' || true)"
[[ -z "$left" ]] || echo "WARNING: processes left: $left"
echo "logs in $OUT"
exit "$status"
