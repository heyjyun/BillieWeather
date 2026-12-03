#!/usr/bin/env bash
# Installs (or with --remove, removes) the per-user LaunchAgent that runs the AI Insight outcome sweep
# hourly against the currently-deployed Development runtime, independent of BillieWeather Dev.app being
# open. Development machine only: refuses unless ops/dev-update.sh has already deployed a runtime here
# (there is nothing to sweep otherwise). Unlike ops/install-recovery-agent.sh this does not gate on
# ~/.billieweather-dev/role == devbox — that flag is specific to agent-session recovery, not Development
# deployment, and may be unset on a machine that is nonetheless already running Development (verified:
# this one is).
set -euo pipefail
cd "$(dirname "$0")/.."
BASE="${BILLIE_DEV_UPDATE_HOME:-$HOME/.billieweather-dev/dev-update}"
BIN="$BASE/bin/insight-outcomes-sweep.sh"
P="$HOME/Library/LaunchAgents/com.billieweather.insight-outcomes.plist"
launchctl bootout "gui/$(id -u)" "$P" 2>/dev/null || true
if [[ "${1:-}" == --remove ]]; then rm -f "$P" "$BIN"; echo "removed"; exit 0; fi
[[ -d "$BASE" ]] || { echo "no Development deploy history at $BASE — run ops/dev-update.sh first" >&2; exit 1; }
mkdir -p "$HOME/.billieweather-dev/logs" "$(dirname "$P")" "$(dirname "$BIN")"
# launchd jobs cannot read ~/Documents (same reason ops/dev-update.sh keeps its own agent copy outside
# the checkout) — copy the script there instead of pointing the LaunchAgent at the live repo path.
cp ops/insight-outcomes-sweep.sh "$BIN.new" && chmod 700 "$BIN.new" && mv -f "$BIN.new" "$BIN"
sed -e "s#__BIN__#$BIN#g" -e "s#__HOME__#$HOME#g" ops/launchd/com.billieweather.insight-outcomes.plist.template >"$P"
plutil -lint "$P" >/dev/null && launchctl bootstrap "gui/$(id -u)" "$P" && echo "installed: $P (running $BIN)"
