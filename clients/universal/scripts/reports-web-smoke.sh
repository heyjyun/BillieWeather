#!/usr/bin/env bash
# One-command real-browser smoke test of Reports Studio (reports-web-smoke.mjs) against COMMITTED code:
#   clients/universal/scripts/reports-web-smoke.sh [<commit>]        (default HEAD)
# Same convention as docs/qa/ocr/scripts/run-acceptance.sh: git-archive export into $TMPDIR (never the
# working tree other sessions are editing), node_modules symlinked from the checkout, and only disposable
# resources — its own TEST_ENV_NUMBER-suffixed local test database (created, seeded with one synthetic user,
# dropped), a Rails test server on a free loopback port, headless Chromium. Everything is torn down on exit.
# Optional env: CHROMIUM_EXECUTABLE (else a cached Playwright Chromium is used); REPORTS_SMOKE_MJS, a
# checks file to run instead of the exported one (iterating on the checks themselves; the app stays <commit>).
set -euo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
SHA="$(git -C "$ROOT" rev-parse "${1:-HEAD}")"
EXPORT="$(mktemp -d "${TMPDIR:-/tmp}/billie-reports-smoke.XXXXXX")"
export RAILS_ENV=test TEST_ENV_NUMBER="_rsmoke$$"
unset DATABASE_URL
SERVER_PID=""
cleanup() {
  [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null && wait "$SERVER_PID" 2>/dev/null || true
  (cd "$EXPORT" && bin/rails db:drop >/dev/null 2>&1) || true
  rm -rf "$EXPORT"
}
trap cleanup EXIT

if [[ -z "${CHROMIUM_EXECUTABLE:-}" ]]; then
  # Playwright's browser cache: macOS, then Linux (CI installs it with `npx playwright-core install chromium`).
  CHROMIUM_EXECUTABLE="$(ls -d "$HOME"/Library/Caches/ms-playwright/chromium-*/chrome-mac*/"Google Chrome for Testing.app"/Contents/MacOS/"Google Chrome for Testing" \
    "$HOME"/.cache/ms-playwright/chromium-*/chrome-linux*/chrome 2>/dev/null | tail -1 || true)"
  [[ -n "$CHROMIUM_EXECUTABLE" ]] || { echo "No Chromium found; set CHROMIUM_EXECUTABLE" >&2; exit 1; }
fi
export CHROMIUM_EXECUTABLE

git -C "$ROOT" archive "$SHA" | tar -x -C "$EXPORT"
ln -s "$ROOT/node_modules" "$EXPORT/node_modules"
ln -s "$ROOT/clients/universal/node_modules" "$EXPORT/clients/universal/node_modules"
# Gems: .bundle/config and vendor/bundle are gitignored, so the export lacks them. In CI ruby/setup-ruby's
# bundler-cache installs into the checkout's vendor/bundle (path kept in .bundle/config); without these links
# bin/theme (run by yarn build:css) fails with "bundler: failed to load command: bin/theme". Locally, where
# gems live in the Ruby install, neither exists and this is a no-op.
[[ -d "$ROOT/.bundle" ]] && ln -s "$ROOT/.bundle" "$EXPORT/.bundle"
if [[ -d "$ROOT/vendor/bundle" ]]; then mkdir -p "$EXPORT/vendor"; ln -s "$ROOT/vendor/bundle" "$EXPORT/vendor/bundle"; fi
cd "$EXPORT"
echo "commit $SHA, database suffix $TEST_ENV_NUMBER"
# Compiled Rails assets are gitignored build output: build them from the exported source, as CI does
# (copying the checkout's would serve whatever another session last built from its working tree).
yarn build >"$EXPORT/assets-build.log" 2>&1 && yarn build:css >>"$EXPORT/assets-build.log" 2>&1 \
  || { tail -40 "$EXPORT/assets-build.log" >&2; exit 1; }

bin/rails db:create db:schema:load >/dev/null
REPORTS_SMOKE_PASSWORD="Smoke-Only-$(openssl rand -hex 8)"
export REPORTS_SMOKE_PASSWORD
bin/rails runner '
  user = User.create!(email: "reportssmoke@example.invalid", password: ENV["REPORTS_SMOKE_PASSWORD"], password_confirmation: ENV["REPORTS_SMOKE_PASSWORD"],
    first_name: "Reports", last_name: "Smoke", nickname: "Smoke", usage_region: "US", time_zone: "UTC")
  user.create_default_team
  checking = user.finance_bank_accounts.create!(name: "Checking", custom_name: "Checking", account_type: "checking", currency: "USD",
    manual: true, include_in_net_worth: true, opening_balance: 5000, opening_balance_on: Date.current.beginning_of_year - 1)
  ledger = Finance::Ledger.new(user)
  6.times do |i|
    month = Date.current.beginning_of_month << i
    ledger.create(description: "Salary", kind: "income", amount: "4000.00", account_id: checking.id, booked_on: month.iso8601, category: "Salary")
    ledger.create(description: "Groceries", kind: "expense", amount: "#{300 + i * 10}.00", account_id: checking.id, booked_on: (month + 3).iso8601, category: "Groceries")
    ledger.create(description: "Rent", kind: "expense", amount: "1500.00", account_id: checking.id, booked_on: (month + 1).iso8601, category: "Housing")
  end
' >/dev/null

PORT="$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
bin/rails server -b 127.0.0.1 -p "$PORT" -P "$EXPORT/tmp/smoke-server.pid" >"$EXPORT/server.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 90); do
  curl -fsS -o /dev/null "http://127.0.0.1:$PORT/users/sign_in" 2>/dev/null && break
  kill -0 "$SERVER_PID" 2>/dev/null || { tail -40 "$EXPORT/server.log" >&2; exit 1; }
  sleep 1
done

if [[ -n "${REPORTS_SMOKE_MJS:-}" ]]; then cp "$REPORTS_SMOKE_MJS" clients/universal/scripts/reports-web-smoke.mjs; fi
REPORTS_SMOKE_ORIGIN="http://127.0.0.1:$PORT" node clients/universal/scripts/reports-web-smoke.mjs
