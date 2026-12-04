#!/usr/bin/env bash
# Installs (or with --remove, removes) the per-user LaunchAgent that runs the Cash Flow Forecast 2.0
# reconciliation + learning sweep against the currently-deployed Development runtime, independent of
# BillieWeather Dev.app being open. Development machine only: refuses unless ops/dev-update.sh has
# already deployed a runtime here (there is nothing to reconcile otherwise). Same pattern as
# ops/install-receivables-sweep-agent.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
BASE="${BILLIE_DEV_UPDATE_HOME:-$HOME/.billieweather-dev/dev-update}"
BIN="$BASE/bin/forecast-learning-sweep.sh"
P="$HOME/Library/LaunchAgents/com.billieweather.forecast-learning.plist"
launchctl bootout "gui/$(id -u)" "$P" 2>/dev/null || true
if [[ "${1:-}" == --remove ]]; then rm -f "$P" "$BIN"; echo "removed"; exit 0; fi
[[ -d "$BASE" ]] || { echo "no Development deploy history at $BASE — run ops/dev-update.sh first" >&2; exit 1; }
mkdir -p "$HOME/.billieweather-dev/logs" "$(dirname "$P")" "$(dirname "$BIN")"
# launchd jobs cannot read ~/Documents — copy the script there instead of pointing the LaunchAgent at
# the live repo path (same reason ops/install-receivables-sweep-agent.sh does this).
cp ops/forecast-learning-sweep.sh "$BIN.new" && chmod 700 "$BIN.new" && mv -f "$BIN.new" "$BIN"
sed -e "s#__BIN__#$BIN#g" -e "s#__HOME__#$HOME#g" ops/launchd/com.billieweather.forecast-learning.plist.template >"$P"
plutil -lint "$P" >/dev/null && launchctl bootstrap "gui/$(id -u)" "$P" && echo "installed: $P (running $BIN)"
