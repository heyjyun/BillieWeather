#!/usr/bin/env bash
# Proves this Mac can develop, test and build BillieWeather on its own, and that it cannot touch
# real data.  ops/doctor.sh [--tests] [--build]
#   (no flag)  tools, isolation and independence checks only (fast, read-only)
#   --tests    + Rails, frontend, Rust and identity-api suites against the isolated cluster
#   --build    + a Dev app build into a temporary folder (never the shipped identifier, never installed)
set -uo pipefail
cd "$(dirname "$0")/.."
FAIL=0; pass() { printf '  \033[32mPASS\033[0m %s\n' "$*"; }; bad() { printf '  \033[31mFAIL\033[0m %s\n' "$*"; FAIL=$((FAIL+1)); }
chk() { local label="$1"; shift; if "$@" >/dev/null 2>&1; then pass "$label"; else bad "$label"; fi; }
eval "$(mise activate bash 2>/dev/null)" || true

echo "== Tools"
chk "ruby $(cat .ruby-version)"          bash -c '[[ "$(ruby -e "print RUBY_VERSION")" == "$(cat .ruby-version)" ]]'
chk "node 24+"                            bash -c '[[ "$(node -p "process.versions.node.split(\".\")[0]")" -ge 24 ]]'
chk "rustc >= 1.94"                       bash -c 'v=$(rustc -V | cut -d" " -f2); [[ "$(printf "%s\n1.94.0\n" "$v" | sort -V | head -1)" == 1.94.0 ]]'
chk "uv + identity-api .venv"             test -x services/identity-api/.venv/bin/python
chk "pg_ctl (PostgreSQL)"                 command -v pg_ctl
chk "sqlite3, hdiutil, codesign, shasum"  bash -c 'command -v sqlite3 && command -v hdiutil && command -v codesign && command -v shasum'
chk "frontend dependencies"               test -d clients/universal/node_modules
chk "gems"                                bundle check

echo "== Independence (nothing from the MacBook)"
chk "dotenv files absent or local devdb cluster only (ops/local-dev-env.sh --check)" ops/local-dev-env.sh --check
chk "no database URL in the shell"        bash -c '[[ -z "${DATABASE_URL:-}${DATABASE_URL_UNPOOLED:-}${PRIMARY_DATABASE_URL:-}" ]]'
chk "no Neon host in shell environment"   bash -c '! env | grep -qi "neon.tech"'
chk "local devdb cluster running (ops/local-production/devdb/devdb.sh status)" bash -c 'ops/local-production/devdb/devdb.sh status | grep -q "^running"'
chk "no MacBook hostnames in config"      bash -c '! git grep -nIE "MacBook[A-Za-z0-9-]*\.local|\.local:[0-9]+|100\.[0-9]+\.[0-9]+\.[0-9]+:" -- config clients/universal/src clients/universal/scripts ops bin'
chk "shipped app data absent on this Mac (per \$HOME, not per machine)" bash -c 'source ops/lib/stable-guard.sh && stable_home_independent'
chk "isolated backend up (ops/dev-services.sh start)" bash -c 'curl -fsS -o /dev/null http://127.0.0.1:38530/up && curl -fsS -o /dev/null http://127.0.0.1:38531/health'
if [[ -f "$HOME/.billieweather-dev/local-root" ]]; then
  export BILLIE_LOCAL_ROOT; BILLIE_LOCAL_ROOT="$(cat "$HOME/.billieweather-dev/local-root")"
  chk "cluster is socket-only and verified" bin/billie-local verify
fi

if [[ " $* " == *" --tests "* ]]; then
  echo "== Test suites (isolated cluster, synthetic fixtures)"
  chk "Rails"            bin/billie-local test
  frontend_tests=(run)
  rust_tests=(test --quiet)
  if [[ "${BILLIE_OCR_ENABLED:-0}" == 0 ]]; then
    echo "OCR disabled for this release; real-engine acceptance deferred"
    frontend_tests+=(--exclude test/ocr/appleVision.real.test.ts --exclude test/ocr/chain.real.test.ts)
    rust_tests+=(-- --skip recognizes_a_synthetic_statement_through_ffi_and_recovers_after_bad_input)
  fi
  chk "frontend (vitest)" bash -c 'cd clients/universal && npx vitest "$@"' _ "${frontend_tests[@]}"
  if [[ "${BILLIE_OCR_ENABLED:-0}" != 0 ]]; then
    # A build that enables OCR must prove its real engines: a skipped real-engine test is a failure here,
    # because a missing engine or browser makes these suites skip, which would otherwise read as a pass.
    chk "OCR real engines ran (none skipped)" bash -c 'cd clients/universal && R="$(mktemp -t billie-ocr-real).json" && trap "rm -f \"$R\"" EXIT &&
      npx vitest run test/ocr/appleVision.real.test.ts test/ocr/chain.real.test.ts test/ocr/tesseract.real.test.ts test/ocr/browser.real.test.ts --reporter=json --outputFile="$R" >/dev/null 2>&1;
      node -e "const r=require(process.argv[1]); const s=r.numPendingTests+r.numTodoTests; if (r.numTotalTests===0||s>0||r.numFailedTests>0){console.error(\`ran \${r.numTotalTests}, failed \${r.numFailedTests}, skipped \${s}\`);process.exit(1)}" "$R"'
  fi
  chk "typecheck"        bash -c 'cd clients/universal && npm run -s typecheck'
  chk "Rust (cargo test)" bash -c 'cd clients/universal/src-tauri && cargo "$@"' _ "${rust_tests[@]}"
  U="postgresql:///billie_isolated_test?host=$BILLIE_LOCAL_ROOT/socket&port=35531&user=billie_isolated"
  chk "identity-api (pytest)" bash -c "cd services/identity-api && env -i HOME=\"$HOME\" PATH=\"$PATH\" IDENTITY_TEST_DATABASE_URL='$U' IDENTITY_RAILS_COMPAT=1 IDENTITY_ENV=test .venv/bin/python -m pytest -q -p no:warnings"
fi

if [[ " $* " == *" --build "* ]]; then
  echo "== Dev app build (com.billieweather.client.dev, into a temporary folder; nothing is installed)"
  chk "Dev app builds with the Dev identifier" bash -c 'T="$(mktemp -d -t billie-doctor-build)"; trap "rm -rf \"$T\"" EXIT; cd clients/universal && CARGO_TARGET_DIR="$T" BILLIE_VARIANT=dev BILLIE_API_URL=http://localhost:3000 BILLIE_IDENTITY_URL=http://localhost:8100 node scripts/tauri.mjs build --bundles app >/dev/null && [[ "$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$T/release/bundle/macos/BillieWeather Dev.app/Contents/Info.plist")" == com.billieweather.client.dev ]]'
fi

echo; (( FAIL )) && { echo "$FAIL check(s) failed."; exit 1; } || echo "All checks passed."
