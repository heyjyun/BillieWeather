#!/usr/bin/env bash
# Runs the Receivables Intelligence 2.0 daily sweep (finance:receivables_sweep) against the
# currently-deployed Development runtime: persists today's prediction snapshots, suggests payment
# matches, and marks missed payment promises. Invoked daily by the
# com.billieweather.receivables-sweep LaunchAgent (install with ops/install-receivables-sweep-agent.sh)
# so the closed-loop data keeps advancing even when BillieWeather Dev.app is closed. Safe to run with
# no deployed runtime yet (no-op) and safe to run twice (every step it calls is idempotent).
set -uo pipefail
BASE="${BILLIE_DEV_UPDATE_HOME:-$HOME/.billieweather-dev/dev-update}"
RT="$BASE/runtime/current"
LOG="$HOME/.billieweather-dev/logs/receivables-sweep.log"
mkdir -p "$(dirname "$LOG")"
log() { printf '%s receivables-sweep: %s\n' "$(date '+%F %T')" "$*"; }

if [[ ! -d "$RT" ]]; then
  log "no deployed Development runtime yet at $RT; skipping"
  exit 0
fi

cd "$RT" || { log "could not cd into $RT"; exit 0; }
export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
eval "$(mise activate bash 2>/dev/null)" 2>/dev/null || true
[[ -f ops/lib/dev-google-env.sh ]] && . ops/lib/dev-google-env.sh rails 2>>"$LOG"

log "starting sweep from $RT"
if bundle exec rake finance:receivables_sweep >>"$LOG" 2>&1; then
  log "sweep completed"
else
  log "sweep failed, exit $?"
fi
