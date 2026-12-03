#!/usr/bin/env bash
# Runs the AI Insight outcome sweep (finance:insight_outcomes_sweep) against the currently-deployed
# Development runtime. Invoked hourly by the com.billieweather.insight-outcomes LaunchAgent (install
# with ops/install-insight-outcomes-agent.sh) so the behavioral/outcome feedback loop keeps advancing
# even when BillieWeather Dev.app is closed. Safe to run with no deployed runtime yet (no-ops) and safe
# to run twice (Finance::InsightOutcomes.sweep! is idempotent).
set -uo pipefail
BASE="${BILLIE_DEV_UPDATE_HOME:-$HOME/.billieweather-dev/dev-update}"
RT="$BASE/runtime/current"
LOG="$HOME/.billieweather-dev/logs/insight-outcomes.log"
mkdir -p "$(dirname "$LOG")"
log() { printf '%s insight-outcomes: %s\n' "$(date '+%F %T')" "$*"; }

if [[ ! -d "$RT" ]]; then
  log "no deployed Development runtime yet at $RT; skipping"
  exit 0
fi

cd "$RT" || { log "could not cd into $RT"; exit 0; }
export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
eval "$(mise activate bash 2>/dev/null)" 2>/dev/null || true
[[ -f ops/lib/dev-google-env.sh ]] && . ops/lib/dev-google-env.sh rails 2>>"$LOG"
[[ -f ops/lib/dev-ai-env.sh ]] && . ops/lib/dev-ai-env.sh 2>>"$LOG"

log "starting sweep from $RT"
if bundle exec rake finance:insight_outcomes_sweep >>"$LOG" 2>&1; then
  log "sweep completed"
else
  log "sweep failed, exit $?"
fi
