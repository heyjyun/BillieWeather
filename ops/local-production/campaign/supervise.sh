#!/bin/bash
# Unattended continuation supervisor for a Claude Code campaign (see STATE.md D7).
# Run inside tmux from a terminal (launchd cannot read ~/Documents):
#   tmux new -d -s billie-lfp-supervisor "bash ops/local-production/campaign/supervise.sh"
# Env: CAMPAIGN_LABEL, CAMPAIGN_STATE (state.json), CLAUDE_CONFIG_DIR, IDLE_MIN (25), POLL_SEC (300),
#      RUN_TIMEOUT_SEC (14400), CLAUDE_BIN, SUPERVISOR_ONCE=1 (single pass, for tests), PROMPT_FILE,
#      MAX_RUNS_PER_DAY (8). Kill switch: touch $RT/STOP. Fast failures (< 5 min, no session) back off
#      exponentially (10 min .. 2 h); after 5 in a row the supervisor stops launching and writes $RT/ATTENTION.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/../../.." && pwd)
LABEL=${CAMPAIGN_LABEL:-claude-2070f229}
LEAD_SESSION=${LEAD_SESSION:-${LABEL#claude-}}
STATE=${CAMPAIGN_STATE:-$REPO/docs/campaigns/local-first-production/state.json}
RT=${CAMPAIGN_RUNTIME:-$HOME/.billieweather-dev/campaigns/$LABEL}
CFG=${CLAUDE_CONFIG_DIR:-$HOME/.claude-second}
PROJ=$CFG/projects/$(echo "$REPO" | sed 's#[/.]#-#g')
IDLE_MIN=${IDLE_MIN:-25}; POLL=${POLL_SEC:-300}; TMO=${RUN_TIMEOUT_SEC:-14400}; MAXRUNS=${MAX_RUNS_PER_DAY:-8}
CLAUDE=${CLAUDE_BIN:-$HOME/.local/bin/claude}
PROMPT_FILE=${PROMPT_FILE:-$REPO/ops/local-production/campaign/continue-prompt.md}
mkdir -p "$RT/runs"; touch "$RT/sessions.txt"
log() { printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$*" | tee -a "$RT/supervisor.log"; }
status() { /usr/bin/python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1])).get("status",""))' "$STATE" 2>/dev/null; }

# newest activity (minutes) across the lead session, its subagents, and headless sessions this supervisor started
idle_minutes() {
  local newest=0 f m id
  while IFS= read -r f; do
    id=${f#"$PROJ"/}; id=${id%%/*}; id=${id%.jsonl}
    if [[ "$id" == "$LEAD_SESSION"* ]] || grep -qx "$id" "$RT/sessions.txt"; then
      m=$(stat -f %m "$f"); (( m > newest )) && newest=$m
    fi
  done < <(find "$PROJ" -name '*.jsonl' -type f 2>/dev/null)
  (( newest == 0 )) && { echo 99999; return; }
  echo $(( ($(date +%s) - newest) / 60 ))
}

pass() {
  local st; st=$(status)
  case "$st" in COMPLETED|BLOCKED) log "state=$st, supervisor exiting"; return 9;; esac
  [[ -f "$RT/STOP" ]] && { log "kill switch $RT/STOP present, not launching"; echo STOPPED >"$RT/state"; return 0; }
  [[ -f "$RT/ATTENTION" ]] && { log "needs attention: $(cat "$RT/ATTENTION")"; echo BLOCKED >"$RT/state"; return 0; }
  if [[ -f "$RT/backoff_until" ]] && (( $(date +%s) < $(cat "$RT/backoff_until") )); then
    log "backing off until $(date -r "$(cat "$RT/backoff_until")")"; return 0; fi
  local today; today=$(date +%Y%m%d)
  if (( $(ls "$RT/runs" 2>/dev/null | grep -c "^$today") >= MAXRUNS )); then log "daily run cap $MAXRUNS reached"; return 0; fi
  if [[ -f "$RT/run.pid" ]] && kill -0 "$(cat "$RT/run.pid")" 2>/dev/null; then log "headless run alive pid=$(cat "$RT/run.pid")"; return 0; fi
  if [[ -f "$RT/reset_until" ]]; then
    local until; until=$(cat "$RT/reset_until")
    if (( $(date +%s) < until )); then log "WAITING_FOR_USAGE_RESET until $(date -r "$until")"; echo WAITING_FOR_USAGE_RESET >"$RT/state"; return 0; fi
    rm -f "$RT/reset_until"
  fi
  local idle; idle=$(idle_minutes)
  if (( idle < IDLE_MIN )); then log "lead active (idle ${idle}m)"; echo RUNNING >"$RT/state"; return 0; fi
  local n; n=$(date +%Y%m%dT%H%M%S); local out="$RT/runs/$n.json"
  log "lead idle ${idle}m, starting headless continuation $n"; echo RECOVERING >"$RT/state"
  ( cd "$REPO" && CLAUDE_CONFIG_DIR="$CFG" exec /usr/bin/caffeinate -i -s /usr/bin/perl -e 'alarm shift; exec @ARGV' "$TMO" \
      "$CLAUDE" -p --permission-mode auto --output-format json "$(cat "$PROMPT_FILE")" </dev/null >"$out" 2>&1 ) &
  echo $! >"$RT/run.pid"
  local t0; t0=$(date +%s)
  wait "$(cat "$RT/run.pid")"; local rc=$?; local dur=$(( $(date +%s) - t0 ))
  rm -f "$RT/run.pid"
  local sid; sid=$(/usr/bin/python3 -I -c 'import json,sys
try: print(json.load(open(sys.argv[1])).get("session_id",""))
except Exception: print("")' "$out")
  [[ -n "$sid" ]] && echo "$sid" >>"$RT/sessions.txt"
  if (( rc != 0 )) && grep -qiE "usage limit|hit your .*limit" "$out"; then
    local t; t=$(/usr/bin/python3 -I "$REPO/ops/local-production/campaign/reset_time.py" "$out")
    echo "$t" >"$RT/reset_until"; log "usage limit, reset at $(date -r "$t") (rc=$rc)"
  elif (( rc != 0 && dur < 300 )) && [[ -z "$sid" ]]; then
    local n_fail; n_fail=$(( $(cat "$RT/fast_failures" 2>/dev/null || echo 0) + 1 )); echo $n_fail >"$RT/fast_failures"
    local wait_s=$(( 600 * (1 << (n_fail - 1)) )); (( wait_s > 7200 )) && wait_s=7200
    echo $(( $(date +%s) + wait_s )) >"$RT/backoff_until"
    log "fast failure #$n_fail rc=$rc after ${dur}s, backing off ${wait_s}s"
    (( n_fail >= 5 )) && echo "5 consecutive fast failures; last output $out" >"$RT/ATTENTION"
  else
    rm -f "$RT/fast_failures" "$RT/backoff_until"
    log "headless run ended rc=$rc after ${dur}s session=$sid"
  fi
}

log "supervisor start label=$LABEL repo=$REPO"
while :; do
  pass; [[ $? == 9 ]] && exit 0
  [[ "${SUPERVISOR_ONCE:-0}" == 1 ]] && exit 0
  sleep "$POLL"
done
