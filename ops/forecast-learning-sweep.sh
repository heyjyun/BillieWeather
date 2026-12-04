#!/usr/bin/env bash
# Runs the Cash Flow Forecast 2.0 reconciliation + learning sweep (finance:forecast_outcomes_sweep)
# against the currently-deployed Development runtime: reconciles every due Finance::ForecastSnapshot
# into a Finance::ForecastOutcome (Data Loop C) and, through Finance::ForecastReconciliation.run,
# re-evaluates Finance::ForecastPatterns for every user it just touched (Data Loop D/E) -- so the
# baseline/scenario learned-bias knowledge keeps advancing even when BillieWeather Dev.app is closed.
# Invoked daily by the com.billieweather.forecast-learning LaunchAgent (install with
# ops/install-forecast-learning-agent.sh). Development only; never touches Production scheduling.
# Safe to run with no deployed runtime yet (no-op) and safe to run twice (the task is idempotent:
# an already-verified outcome is left alone, and Finance::ForecastPatterns.promote! re-evaluates
# from current evidence rather than accumulating anything).
set -uo pipefail
BASE="${BILLIE_DEV_UPDATE_HOME:-$HOME/.billieweather-dev/dev-update}"
RT="$BASE/runtime/current"
LOG="$HOME/.billieweather-dev/logs/forecast-learning-sweep.log"
mkdir -p "$(dirname "$LOG")"
log() { printf '%s forecast-learning-sweep: %s\n' "$(date '+%F %T')" "$*"; }

if [[ ! -d "$RT" ]]; then
  log "no deployed Development runtime yet at $RT; skipping"
  exit 0
fi

cd "$RT" || { log "could not cd into $RT"; exit 0; }
export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
eval "$(mise activate bash 2>/dev/null)" 2>/dev/null || true
[[ -f ops/lib/dev-google-env.sh ]] && . ops/lib/dev-google-env.sh rails 2>>"$LOG"

log "starting sweep from $RT"
if bundle exec rake finance:forecast_outcomes_sweep >>"$LOG" 2>&1; then
  log "sweep completed"
else
  log "sweep failed, exit $?"
fi
