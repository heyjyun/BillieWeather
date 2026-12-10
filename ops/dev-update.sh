#!/usr/bin/env bash
# Automatic Development updates: committed `main` → Development Web (:3000/:8100) + BillieWeather Dev.app.
#
#   ops/dev-update.sh run [--force]    update to the current committed main (no-op when already there)
#   ops/dev-update.sh status           deployed commit, installed Dev.app build/commit, services, last failure
#   ops/dev-update.sh tick             finish a deferred install; restart whichever deployed service is down
#   ops/dev-update.sh supervise <name> <snapshot>   (internal) keeps one service running; used inside tmux
#   ops/dev-update.sh install-agent    install/refresh the launchd job that runs `tick` (and enable the trigger)
#   ops/dev-update.sh freeze <reason> | unfreeze   hold every update (even --force) until unfrozen, e.g. while this
#                                      Mac also serves Production in a stability window (PWA-175)
#   ops/dev-update.sh remove-agent     unload and delete that job
#
# Triggers: the .githooks/reference-transaction hook starts `run` whenever refs/heads/main moves (commit,
# pull, merge), with the access of the committing session. The launchd job only runs `tick` from a copy
# outside the repository, because macOS privacy protection does not let launchd jobs read ~/Documents.
#
# Every run builds from a `git archive` snapshot of refs/heads/main — never the working tree — so
# uncommitted work from concurrent sessions is never built, served or installed. No branch, worktree or
# checkout is created. Stages, each of which stops the run and keeps the last working build on failure:
#   1. snapshot   git archive <sha> into ~/.billieweather-dev/dev-update/runtime/<sha>; cached dependencies
#   2. validate   Rails eager-load check; Universal typecheck + production bundle (part of the Tauri build)
#   3. migrate    local devdb `billie_development` only (port and name verified); pending migrations must be additive
#   4. build      Dev.app with the commit's build number and embedded commit; bundle checks as install-dev.sh
#   5. services   restart Rails/identity from the snapshot in tmux (billie-rails, billie-id); health checks;
#                 on failure the previous snapshot is restarted
#   6. install    swap /Applications/BillieWeather Dev.app (previous copies kept); deferred while Dev is open
# Stable (/Applications/BillieWeather.app), its data, Production and the Neon production branch are never
# touched. Runs are serialized by a lock; the job runs at background priority.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
BASE="${BILLIE_DEV_UPDATE_HOME:-$HOME/.billieweather-dev/dev-update}"
RUNTIMES="$BASE/runtime"; CACHE="$BASE/cache"; LOGS="$BASE/logs"; APPS="$BASE/previous-apps"; STAGED="$BASE/staged"
DEST="/Applications/BillieWeather Dev.app"; DEV_ID=com.billieweather.client.dev
STABLE_APP="/Applications/BillieWeather.app"
PROD_ENDPOINTS="${BILLIE_PROD_ENDPOINTS:-ep-raspy-sound}"   # Neon production endpoint ids: never migrate these
LABEL=com.billieweather.dev-update
KEEP_APPS=3; KEEP_RUNTIMES=2
mkdir -p "$RUNTIMES" "$CACHE" "$LOGS" "$APPS" "$STAGED"; chmod 700 "$BASE"
export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
eval "$(mise activate bash 2>/dev/null)" 2>/dev/null || true
ruby_path() { printf '%s' "$HOME/.local/share/mise/installs/ruby/$(tr -d '[:space:]' <"$1/.ruby-version")/bin"; }   # $1 tree; the Ruby its Gemfile pins
if [[ -f "$REPO/.ruby-version" ]]; then
  export PATH="$(ruby_path "$REPO"):$PATH"
elif [[ -f "$RUNTIMES/current/.ruby-version" ]]; then
  # launchd runs the installed copy outside the checkout.
  export PATH="$(ruby_path "$RUNTIMES/current"):$PATH"
fi

say() { printf '%s dev-update: %s\n' "$(date '+%F %T')" "$*"; }
plist() { /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist" 2>/dev/null || echo "-"; }
state() { cat "$BASE/$1" 2>/dev/null || true; }
setstate() { printf '%s\n' "$2" >"$BASE/$1"; }
notify() { osascript -e "display notification \"$2\" with title \"BillieWeather Dev\" subtitle \"$1\"" >/dev/null 2>&1 || true; }
pid_on() { lsof -nP -t -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | head -1 || true; }
cwd_of() { lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1; }
dev_running() { pgrep -f "BillieWeather Dev.app/Contents/MacOS/" >/dev/null 2>&1; }
embeds() { [[ -n "$2" ]] && grep -aqF "$2" "$1/Contents/MacOS/billieweather" 2>/dev/null; }   # Rust packs literals: search bytes
all_but_newest() { sort | awk -v k="$1" '{a[NR]=$0} END {for (i = 1; i <= NR - k; i++) print a[i]}'; }
snapshots() { local d; for d in "$RUNTIMES"/*; do [[ -d "$d" && ! -L "$d" ]] && echo "$d"; done; return 0; }   # never the current link
current_runtime() {  # prints the deployed snapshot; recreates runtime/current from the deployed state if it is missing
  local rt d; rt="$(readlink "$RUNTIMES/current" 2>/dev/null || true)"
  if [[ -n "$rt" && -d "$rt" ]]; then echo "$rt"; return 0; fi
  d="$(state deployed)"; [[ "$d" =~ ^[0-9a-f]{40}$ ]] || return 1
  rt="$RUNTIMES/${d:0:12}"; [[ -d "$rt" && "$(cat "$rt/REVISION" 2>/dev/null)" == "$d" ]] || return 1
  ln -sfn "$rt" "$RUNTIMES/current.new" && mv -fh "$RUNTIMES/current.new" "$RUNTIMES/current"
  say "runtime/current was missing; relinked to deployed snapshot ${rt##*/}" >&2
  echo "$rt"
}
refresh_agent_copy() {  # launchd runs a copy outside ~/Documents; keep it identical to the committed script
  local bin="$BASE/bin/dev-update.sh" src; src="$(git -C "$REPO" show "$SHA:ops/dev-update.sh" 2>/dev/null)" || return 0
  [[ -f "$bin" ]] && [[ "$(cat "$bin")" == "$src" ]] && return 0
  mkdir -p "$BASE/bin"; printf '%s\n' "$src" >"$bin.new" && chmod 700 "$bin.new" && mv -f "$bin.new" "$bin"
  say "refreshed the launchd copy of dev-update.sh from ${SHA:0:12}"
}

FAIL_STAGE=""
fail() {  # $1 stage, $2 reason — keeps the last working build and services
  setstate failed-sha "${SHA:-?}"; setstate failed-reason "$1: $2 ($(date '+%F %T'), log ${LOG:-?})"
  say "FAILED at $1: $2"; notify "Update to ${SHA:0:8} failed" "$1: $2. The previous Dev build stays installed."
  again
  exit 1
}
again() {  # main moved while this run held the lock (its trigger was skipped): go again for the newest commit
  [[ "${MODE:-}" == run && -n "${SHA:-}" ]] || return 0
  local now; now="$(git -C "$REPO" rev-parse --verify refs/heads/main 2>/dev/null || true)"
  [[ -n "$now" && "$now" != "$SHA" ]] || return 0
  # Hand the lock over: release it AND forget it. It used to stay listed in LOCKS, so this run's exit trap removed
  # lock.d a second time, after the new run might already have taken it; a third run could then build alongside.
  drop_lock "$BASE/lock.d"; say "main moved to ${now:0:12} during this run; updating again"
  (cd / && nohup nice -n 10 "$REPO/ops/dev-update.sh" run >/dev/null 2>&1 &)
}

LOCKS=()
mine() { [[ "$(cat "$1/pid" 2>/dev/null || true)" == "$$" ]]; }   # a lock is only ever removed by the run that holds it
release_locks() { local l; for l in ${LOCKS[@]+"${LOCKS[@]}"}; do if mine "$l"; then rm -rf "$l"; fi; done; }
trap release_locks EXIT
reclaim() {  # $1 lock dir, $2 the dead holder's pid ("" when it never wrote one). The rename is atomic, so of several
  # waiters that judged the same lock stale only one removes it, and none removes a lock taken since (PWA-176).
  local aside="$1.stale.$$"
  mv "$1" "$aside" 2>/dev/null || return 0
  if [[ "$(cat "$aside/pid" 2>/dev/null || true)" == "$2" ]]; then rm -rf "$aside"; return 0; fi
  # Not the lock that was judged stale: a new holder took it in between. Give it back.
  if [[ ! -e "$1" ]]; then mv "$aside" "$1" 2>/dev/null || rm -rf "$aside"; else rm -rf "$aside"; fi
}
take_lock() {  # $1 lock dir, $2 wait|try — mkdir is atomic; a lock whose holder process is gone is reclaimed
  local lock="$1" pid waited=0
  while ! mkdir "$lock" 2>/dev/null; do
    pid="$(cat "$lock/pid" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && ! kill -0 "$pid" 2>/dev/null; then reclaim "$lock" "$pid"; continue; fi
    # A holder that died between mkdir and writing its pid left a lock nobody could ever reclaim. The pid is written
    # in the same instant, so a lock still without one after a minute has no holder.
    if [[ -z "$pid" ]] && [[ -n "$(find "$lock" -maxdepth 0 -mmin +1 2>/dev/null)" ]]; then reclaim "$lock" ""; continue; fi
    [[ "$2" == wait ]] || return 1
    (( waited++ > 600 )) && { say "lock wait timed out ($lock)"; exit 1; }; sleep 1
  done
  echo $$ >"$lock/pid"; LOCKS+=("$lock")
}
drop_lock() { if mine "$1"; then rm -rf "$1"; fi; local kept=() l; for l in ${LOCKS[@]+"${LOCKS[@]}"}; do [[ "$l" == "$1" ]] || kept+=("$l"); done; LOCKS=("${kept[@]+"${kept[@]}"}"); }
# Two locks: builds hold lock.d for minutes; starting/stopping services takes services.lock.d for seconds,
# so tick can still bring a crashed service back while a build is running.
acquire() { take_lock "$BASE/lock.d" try || { say "another update is running (pid $(cat "$BASE/lock.d/pid" 2>/dev/null)); skipping"; exit 0; }; }
services_lock() { take_lock "$BASE/services.lock.d" wait; }
services_unlock() { drop_lock "$BASE/services.lock.d"; }

# --- 6. install (also used to finish a deferred install) ----------------------------------------------
install_app() {  # $1 built bundle, $2 sha, $3 build number
  local built="$1" new="/Applications/.BillieWeather Dev.app.installing"
  if dev_running; then
    if [[ "$built" != "$STAGED/"* ]]; then rm -rf "$STAGED/app"; mkdir -p "$STAGED/app"; ditto "$built" "$STAGED/app/BillieWeather Dev.app"; fi
    setstate staged-build "$2 $3"; say "BillieWeather Dev is open: build $3 is staged and installs after you quit it"
    notify "Build $3 ready" "Quit BillieWeather Dev to finish the update (checked every few minutes)."
    return 0
  fi
  rm -rf "$new"; ditto "$built" "$new"
  codesign --verify --deep --strict "$new" || { rm -rf "$new"; fail install "copied bundle failed signature verification"; }
  [[ "$(plist "$new" CFBundleIdentifier)" == "$DEV_ID" && "$(plist "$new" CFBundleVersion)" == "$3" ]] || { rm -rf "$new"; fail install "copied bundle has the wrong identity or build"; }
  if [[ -d "$DEST" ]]; then
    local keep; keep="$APPS/$(date +%Y%m%d-%H%M%S)-build$(plist "$DEST" CFBundleVersion)"; mkdir -p "$keep"
    mv "$DEST" "$keep/"
  fi
  mv "$new" "$DEST"
  ls -1d "$APPS"/*/ 2>/dev/null | all_but_newest "$KEEP_APPS" | while read -r d; do rm -rf "$d"; done || true
  [[ "$(plist "$DEST" CFBundleVersion)" == "$3" ]] && embeds "$DEST" "$2" || fail install "installed app does not report build $3 / commit $2"
  rm -rf "$STAGED/app"; setstate staged-build ""
  setstate installed "$2 $3"; say "installed $DEST: build $3, commit $2"
}

finish_staged() {
  local s; s="$(state staged-build)"; [[ -n "$s" && -d "$STAGED/app/BillieWeather Dev.app" ]] || return 0
  dev_running && return 0
  SHA="${s%% *}"; install_app "$STAGED/app/BillieWeather Dev.app" "${s%% *}" "${s##* }"
  notify "Updated to build ${s##* }" "BillieWeather Dev now runs commit ${SHA:0:8}."
}

# --- dependencies: cached per lockfile, cloned (APFS copy-on-write) into each snapshot -----------------
deps() {  # $1 snapshot
  local rt="$1" h c
  h="$(shasum -a 256 "$rt/clients/universal/package-lock.json" | cut -c1-16)"; c="$CACHE/universal-node_modules-$h"
  if [[ ! -d "$c" ]]; then
    say "installing Universal Client dependencies (lockfile $h)"
    (cd "$rt/clients/universal" && npm ci --prefer-offline --no-audit --no-fund --loglevel=error) || fail snapshot "npm ci failed"
    mv "$rt/clients/universal/node_modules" "$c.tmp" && mv "$c.tmp" "$c"
  fi
  rm -rf "$rt/clients/universal/node_modules"; cp -cR "$c" "$rt/clients/universal/node_modules"
  h="$(shasum -a 256 "$rt/yarn.lock" | cut -c1-16)"; c="$CACHE/root-node_modules-$h"
  if [[ ! -d "$c" ]]; then
    say "installing web dependencies (yarn.lock $h)"
    (cd "$rt" && yarn install --immutable >/dev/null) || fail snapshot "yarn install failed"
    mv "$rt/node_modules" "$c.tmp" && mv "$c.tmp" "$c"
  fi
  rm -rf "$rt/node_modules"; cp -cR "$c" "$rt/node_modules"
  (cd "$rt" && bundle check >/dev/null 2>&1) || (cd "$rt" && bundle install --quiet) || fail snapshot "bundle install failed"
}

# --- database: local devdb cluster only (Neon is reserved for the Production standby) -----------------
verify_dev_db() {  # $1 snapshot; prints nothing, fails unless .env.local targets the local devdb cluster
  local env="$1/.env.local" url host port rest dbn
  local want="${BILLIE_DEVDB_PORT:-5434}"
  [[ -f "$env" ]] || fail migrate "no .env.local (run ops/local-dev-env.sh)"
  grep -qx 'BILLIE_DB_ENV=local' "$env" || fail migrate ".env.local is not pinned to BILLIE_DB_ENV=local (run ops/local-dev-env.sh)"
  url="$(sed -n 's/^DATABASE_URL_UNPOOLED=//p' "$env" | tr -d '"'"'")"
  [[ -n "$url" ]] || fail migrate "no DATABASE_URL_UNPOOLED in .env.local"
  rest="${url#*@}"; host="${rest%%[/:?]*}"; rest="${rest#"$host"}"; port="${rest#:}"; port="${port%%[/?]*}"; dbn="${url#*://}"; dbn="${dbn#*/}"; dbn="${dbn%%\?*}"
  for p in $PROD_ENDPOINTS; do [[ "$host" != *"$p"* ]] || fail migrate "the database host is the production endpoint ($p); refusing"; done
  [[ "$host" == 127.0.0.1 || "$host" == localhost ]] || fail migrate "database host is not local; Development uses the local devdb cluster"
  [[ "$port" != 5433 && "$port" == "$want" ]] || fail migrate "database port must be the devdb port $want (never the Production port 5433)"
  [[ "$dbn" == *_development ]] || fail migrate "database name must end in _development"
  /opt/homebrew/opt/postgresql@18/bin/pg_isready -q -h 127.0.0.1 -p "$port" || fail migrate "devdb cluster is not running (ops/local-production/devdb/devdb.sh start)"
  # Marker check (when the table exists): the database is the Development one, never a Production copy.
  # Credentials come from the devdb pgpass file, not the command line.
  local user env_marker
  user="${url#*://}"; user="${user%%[:@]*}"
  env_marker="$(PGPASSFILE="${BILLIE_DEVDB_HOME:-$HOME/.billieweather-dev/postgres}/pgpass" PGOPTIONS='-c default_transaction_read_only=on' \
    /opt/homebrew/opt/postgresql@18/bin/psql -XAtq -h 127.0.0.1 -p "$port" -U "$user" -d "$dbn" \
    -c "SELECT environment FROM billie_release.target WHERE singleton" 2>/dev/null)" || env_marker=""
  [[ -z "$env_marker" || "$env_marker" == development ]] || fail migrate "database marker says '$env_marker', not development"
}

judge() {  # $1 snapshot, $2 the deployed snapshot's classifier ("" when there is none), rest: migration files
  # relative to the snapshot → prints the verdicts; status 0 only when every migration is additive.
  # The commit's own classifier is not enough: the commit that adds a destructive migration could also loosen the
  # classifier that judges it. So the classifier of the snapshot that is deployed now (already accepted) must
  # agree whenever the two differ. A classifier change therefore takes effect for migrations of later updates;
  # a migration that needs the new rules at once stops for review like any non-additive one.
  local rt="$1" baseline="$2" verdict rc=0; shift 2
  [[ -f "$rt/ops/migration_safety.rb" ]] || { echo "ops/migration_safety.rb is missing from the snapshot"; return 1; }
  verdict="$(cd "$rt" && ruby ops/migration_safety.rb "$@" 2>&1)" || rc=1
  printf '%s\n' "$verdict"
  if [[ -n "$baseline" && -f "$baseline" ]] && ! cmp -s "$baseline" "$rt/ops/migration_safety.rb"; then
    verdict="$(cd "$rt" && ruby "$baseline" "$@" 2>&1)" || { rc=1; printf 'by the deployed classifier (ops/migration_safety.rb changed in this update): %s\n' "$verdict"; }
  fi
  return $rc
}

migrate() {  # $1 snapshot, $2 the snapshot deployed before this run ("" when there is none)
  local rt="$1" pending f files=() bad="" verdict
  verify_dev_db "$rt"
  pending="$(cd "$rt" && bin/billie-dev-db db:migrate:status 2>&1)" || fail migrate "cannot read migration status: $(echo "$pending" | tail -2 | tr '\n' ' ')"
  # Only pending ("down") migrations are judged; ones already applied are never re-classified.
  pending="$(echo "$pending" | awk '$1=="down"{print $2}')"
  if [[ -z "$pending" ]]; then say "Development database is current"; return 0; fi
  for v in $pending; do
    f="$(ls "$rt"/db/migrate/"$v"_*.rb 2>/dev/null | head -1)"; [[ -n "$f" ]] || { bad="$bad $v(missing file)"; continue; }
    files+=("$f")
  done
  [[ -z "$bad" ]] || fail migrate "pending migrations need review:$bad"
  # Allowlist, fail closed (ops/migration_safety.rb): every statement must be a known-additive schema
  # operation; removals, relaxed constraints/indexes, defaults, raw SQL, data changes and anything
  # unrecognized stop the run. A missing classifier stops it too.
  [[ -f "$rt/ops/migration_safety.rb" ]] || fail migrate "ops/migration_safety.rb is missing from the snapshot; refusing to migrate"
  if ! verdict="$(judge "$rt" "${2:+$2/ops/migration_safety.rb}" "${files[@]#"$rt/"}")"; then
    fail migrate "pending migrations are not purely additive and need review: $(echo "$verdict" | grep -v ': additive$' | tr '\n' ' ' | cut -c1-900)"
  fi
  say "applying $(echo "$pending" | wc -w | tr -d ' ') migration(s) to the local development database: $(echo $pending)"
  (cd "$rt" && bin/billie-dev-db db:migrate) || fail migrate "db:migrate failed"
  (cd "$rt" && bin/billie-dev-db db:abort_if_pending_migrations) || fail migrate "migrations still pending after db:migrate"
}

# --- 4. build -------------------------------------------------------------------------------------------
build_app() {  # $1 snapshot, $2 sha, $3 build number → prints bundle path
  local rt="$1" shim="$BASE/bin"
  mkdir -p "$shim"
  # tauri.mjs reads the build number and source revision from git; the snapshot has no .git.
  cat >"$shim/git" <<'SH'
#!/bin/sh
case "$*" in
  "rev-list --count HEAD") echo "$BILLIE_BUILD_NUMBER"; exit 0 ;;
  "rev-parse HEAD") echo "$BILLIE_SOURCE_REVISION"; exit 0 ;;
  "status --porcelain") exit 0 ;;
esac
exec /usr/bin/git "$@"
SH
  chmod +x "$shim/git"
  export CARGO_TARGET_DIR="$CACHE/cargo-target-dev"
  # On-device OCR for the Dev app only, from the committed ops/dev-ocr.env (absent → OCR off). Only the three
  # BILLIE_OCR_* keys are accepted; tauri.mjs then fetches and verifies the ONNX models or fails the build.
  local ocr=(BILLIE_OCR_ENABLED=0) line
  if [[ -f "$rt/ops/dev-ocr.env" ]]; then
    ocr=()
    while IFS= read -r line || [[ -n "$line" ]]; do
      [[ -z "$line" || "$line" == \#* ]] && continue
      [[ "$line" =~ ^BILLIE_OCR_(ENABLED|WORKFLOWS|ENGINES)=[a-z0-9,_-]*$ ]] || fail build "ops/dev-ocr.env: unexpected line: $line"
      ocr+=("$line")
    done <"$rt/ops/dev-ocr.env"
    say "Dev OCR settings: ${ocr[*]}" >&2  # stdout carries the bundle path
  fi
  (cd "$rt/clients/universal" && env "${ocr[@]}" PATH="$shim:$PATH" BILLIE_BUILD_NUMBER="$3" BILLIE_SOURCE_REVISION="$2" \
    BILLIE_VARIANT=dev BILLIE_API_URL=http://localhost:3000 BILLIE_IDENTITY_URL=http://localhost:8100 \
    node scripts/tauri.mjs build --bundles app) >&2 || fail build "tauri build failed (typecheck, bundle or Rust)"
  local b="$CARGO_TARGET_DIR/release/bundle/macos/BillieWeather Dev.app"
  [[ -d "$b" ]] || fail build "no bundle produced"
  [[ "$(plist "$b" CFBundleIdentifier)" == "$DEV_ID" ]] || fail build "built $(plist "$b" CFBundleIdentifier), expected $DEV_ID"
  [[ "$(plist "$b" CFBundleVersion)" == "$3" ]] || fail build "bundle build number $(plist "$b" CFBundleVersion) != $3"
  embeds "$b" "$2" || fail build "bundle does not embed commit $2"
  grep -aq "localhost:3000" "$b/Contents/MacOS/billieweather" || fail build "build does not point at the local development API"
  ! grep -aq "onrender.com" "$b/Contents/MacOS/billieweather" || fail build "Dev build mentions a hosted server"
  codesign --verify --deep --strict "$b" 2>/dev/null || codesign --force --sign - --timestamp=none "$b" >&2
  codesign --verify --deep --strict "$b" || fail build "bundle failed signature verification"
  echo "$b"
}

# --- 5. services ----------------------------------------------------------------------------------------
# Each service runs under `supervise` inside its own tmux session: a crash is restarted at once (event-driven,
# backoff 2 s doubling to 60 s, reset after 2 minutes up). `tick` (launchd, at login and every 60 s) covers what
# a supervisor cannot: a reboot, a killed tmux server, or a service that listens but stops answering.
RECOVERY_LOG="$LOGS/recovery.log"
event() { printf '%s %s\n' "$(date '+%F %T')" "$*" >>"$RECOVERY_LOG"; }
web_ok() { curl -fs -o /dev/null --max-time 5 http://127.0.0.1:3000/up; }
identity_ok() { curl -fs -o /dev/null --max-time 5 http://127.0.0.1:8100/health; }
stop_port() {
  local pid; pid="$(pid_on "$1")"; [[ -n "$pid" ]] || return 0
  kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || return 0; sleep 0.5; done
  kill -KILL "$pid" 2>/dev/null || true
}
service_port() { case "$1" in rails) echo 3000 ;; identity) echo 8100 ;; esac; }
service_session() { case "$1" in rails) echo billie-rails ;; identity) echo billie-id ;; esac; }
service_command() {  # $1 name, $2 snapshot — the foreground server command (Google sign-in secrets: ops/lib/dev-google-env.sh)
  case "$1" in
    rails) printf '%s' "cd '$2' && eval \"\$(mise activate bash 2>/dev/null)\"; export PATH=\"$(ruby_path "$2"):\$PATH\"; [ -f ops/lib/dev-google-env.sh ] && . ops/lib/dev-google-env.sh rails 2>>'$LOGS/rails.log'; [ -f ops/lib/dev-ai-env.sh ] && . ops/lib/dev-ai-env.sh 2>>'$LOGS/rails.log'; exec bin/rails server -b 127.0.0.1 -p 3000 >>'$LOGS/rails.log' 2>&1" ;;
    identity) printf '%s' "cd '$2/services/identity-api' && { [ -f ../../ops/lib/dev-google-env.sh ] && . ../../ops/lib/dev-google-env.sh identity 2>>'$LOGS/identity.log'; true; } && UV_PROJECT_ENVIRONMENT='$CACHE/identity-venv' exec uv run --frozen uvicorn identity_api.main:app --host 127.0.0.1 --port 8100 --no-access-log >>'$LOGS/identity.log' 2>&1" ;;
  esac
}
supervise() {  # $1 name, $2 snapshot — runs in the service's tmux session until the session is killed
  local name="$1" rt="$2" port delay=2 began code holder lock="$BASE/run/$1.lock"
  port="$(service_port "$name")"; mkdir -p "$BASE/run"
  # One supervisor per service: a second one (duplicate tmux session, manual start) exits at once.
  if ! mkdir "$lock" 2>/dev/null; then
    holder="$(cat "$lock/pid" 2>/dev/null || true)"
    if [[ -n "$holder" ]] && kill -0 "$holder" 2>/dev/null; then event "$name: supervisor $holder already running; duplicate exits"; exit 0; fi
    rm -rf "$lock"; mkdir "$lock"
  fi
  echo $$ >"$lock/pid"; trap 'rm -rf "$lock"' EXIT
  while true; do
    holder="$(pid_on "$port")"
    if [[ -n "$holder" ]]; then  # never two servers on one port: a leftover from another snapshot is stopped
      if [[ "$(cwd_of "$holder")" == "$rt"* ]]; then event "$name: :$port already served from this snapshot (pid $holder); waiting"; while kill -0 "$holder" 2>/dev/null; do sleep 2; done; continue; fi
      event "$name: stopping stray :$port listener $holder from $(cwd_of "$holder")"; stop_port "$port"
    fi
    [[ "$name" == rails ]] && rm -f "$rt/tmp/pids/server.pid"
    began=$(date +%s); event "$name: starting from ${rt##*/}"
    set +e; bash -c "$(service_command "$name" "$rt")"; code=$?; set -e
    (( $(date +%s) - began > 120 )) && delay=2
    event "$name: exited with status $code after $(( $(date +%s) - began )) s; restarting in $delay s"
    sleep "$delay"; delay=$(( delay * 2 > 60 ? 60 : delay * 2 ))
  done
}
start_service() {  # $1 name, $2 snapshot
  local session; session="$(service_session "$1")"
  tmux kill-session -t "$session" 2>/dev/null || true
  [[ "$1" == identity ]] && tmux kill-session -t billie-identity 2>/dev/null || true
  rm -rf "$BASE/run/$1.lock"; stop_port "$(service_port "$1")"
  tmux new-session -d -s "$session" "/bin/bash '$BASE/bin/dev-update.sh' supervise '$1' '$2'"
}
start_services() { start_service identity "$1"; start_service rails "$1"; }
healthy() {  # $1 snapshot, $2 seconds (default 120)
  local ok="" waited=0 limit="${2:-120}"
  while (( waited < limit )); do
    if web_ok && identity_ok; then ok=1; break; fi
    sleep 1; waited=$((waited + 1))
  done
  [[ -n "$ok" ]] || return 1
  [[ "$(cwd_of "$(pid_on 3000)")" == "$1" ]]
}

# --- host guard (PWA-175) --------------------------------------------------------------------------------
# A Development build (Rust release build, Vite bundle, Rails eager load) takes several cores and gigabytes for
# minutes. On a Mac that also serves Production that competes with real users, so an update waits while the host
# is busy and never starts while it is frozen. Thresholds: 1-minute load above MAX_LOAD_PER_CORE x cores, or free
# memory below MIN_FREE_MEMORY percent (memory_pressure). A busy host is re-checked every minute for up to
# LOAD_WAIT seconds while the run holds the lock (commits in between are picked up by `again`), then the update
# is deferred: the next commit, or `run`, starts it. A missing probe never blocks.
MAX_LOAD_PER_CORE="${BILLIE_DEV_UPDATE_MAX_LOAD_PER_CORE:-1.5}"; MIN_FREE_MEMORY="${BILLIE_DEV_UPDATE_MIN_FREE_MEMORY:-10}"
LOAD_WAIT="${BILLIE_DEV_UPDATE_LOAD_WAIT:-1800}"
host_busy() {  # prints why the host is too busy for a build; status 1 when it is not
  local load cores free
  load="$(sysctl -n vm.loadavg 2>/dev/null | tr -d '{}' | awk '{print $1}')"; cores="$(sysctl -n hw.ncpu 2>/dev/null)"
  if [[ "$load" =~ ^[0-9.]+$ && "$cores" =~ ^[0-9]+$ ]] && awk -v l="$load" -v c="$cores" -v m="$MAX_LOAD_PER_CORE" 'BEGIN { exit !(l > c * m) }'; then
    echo "load $load on $cores cores (limit $MAX_LOAD_PER_CORE per core)"; return 0
  fi
  free="$(memory_pressure 2>/dev/null | sed -nE 's/.*free percentage: ([0-9]+)%.*/\1/p' | tail -1)"
  if [[ "$free" =~ ^[0-9]+$ ]] && (( free < MIN_FREE_MEMORY )); then
    echo "free memory ${free}% (limit ${MIN_FREE_MEMORY}%)"; return 0
  fi
  return 1
}
freeze_description() {  # original single-line records have no expiry
  [[ -f "$BASE/freeze" ]] || return 1
  local reason expiry
  { IFS= read -r reason || true; IFS= read -r expiry || true; } <"$BASE/freeze"
  if [[ "$expiry" =~ ^expires_at=([1-9][0-9]{0,10})$ ]]; then
    expiry="${BASH_REMATCH[1]}"
    (( $(date +%s) < expiry )) || return 1
    reason="$reason; expires $(date -r "$expiry" '+%F %T %Z')"
  fi
  echo "${reason:-freeze record requires review}"
}

freeze_updates() {
  local minutes=0 tmp reason
  if [[ "${1:-}" == --for-minutes ]]; then
    [[ "${2:-}" =~ ^[1-9][0-9]{0,6}$ ]] || { echo "expected a positive minute count"; return 2; }
    minutes="$2"; shift 2
  fi
  reason="$*"
  [[ -n "$reason" && "$reason" != *$'\n'* ]] || { echo "usage: ops/dev-update.sh freeze [--for-minutes N] <one-line reason>"; return 2; }
  tmp="$(mktemp "$BASE/freeze.XXXXXX")"
  printf '%s (frozen %s by %s)\n' "$reason" "$(date '+%F %T')" "$(id -un)" >"$tmp"
  if (( minutes > 0 )); then printf 'expires_at=%s\n' "$(( $(date +%s) + minutes * 60 ))" >>"$tmp"; fi
  mv -f "$tmp" "$BASE/freeze"
  echo "updates frozen: $reason"
}

defer_if_frozen() {
  local description
  if description="$(freeze_description)"; then
    setstate deferred "${SHA:0:12} frozen: $description ($(date '+%F %T'))"
    say "updates are frozen ($description); ${SHA:0:12} not built. See ops/dev-update.sh status"; exit 0
  fi
}

host_guard() {  # $1 --force or "" ; exits 0 (deferred) when the update must not start now
  defer_if_frozen
  [[ "$1" != --force ]] || return 0
  local why waited=0
  while why="$(host_busy)"; do
    if (( waited >= LOAD_WAIT )); then
      setstate deferred "${SHA:0:12} host busy: $why ($(date '+%F %T'))"
      say "host is busy ($why) after waiting ${waited} s; ${SHA:0:12} deferred to the next commit or ops/dev-update.sh run"; exit 0
    fi
    (( waited > 0 )) || say "host is busy ($why); waiting up to ${LOAD_WAIT} s before building ${SHA:0:12}"
    sleep 60; waited=$((waited + 60)); defer_if_frozen
  done
  setstate deferred ""
  # main moved while this run waited: hand over to a run for the newest commit instead of building an old one.
  if (( waited > 0 )) && [[ "$(git -C "$REPO" rev-parse --verify refs/heads/main 2>/dev/null)" != "$SHA" ]]; then again; exit 0; fi
}

# --- run ------------------------------------------------------------------------------------------------
run() {
  local force="${1:-}"
  acquire
  SHA="$(git -C "$REPO" rev-parse --verify refs/heads/main)"; BUILD="$(git -C "$REPO" rev-list --count "$SHA")"
  # Refresh the launchd copy before anything can fail: on 2026-11-29 a fix sat unused for 20 minutes after a
  # reboot because the copy was only refreshed after a successful update.
  refresh_agent_copy
  finish_staged
  local short="${SHA:0:12}" rt="$RUNTIMES/${SHA:0:12}"
  if [[ "$force" != --force ]]; then
    if [[ "$(state deployed)" == "$SHA" && "$(plist "$DEST" CFBundleVersion)" == "$BUILD" || "$(state deployed)" == "$SHA" && -n "$(state staged-build)" ]]; then
      current_runtime >/dev/null || true
      if healthy "$rt"; then exit 0; fi
      services_lock; say "services for $short are down; restarting"; event "run: restarting services for $short"; start_services "$rt"; healthy "$rt" || fail services "services for $short do not come up"; exit 0
    fi
    [[ "$(state failed-sha)" != "$SHA" ]] || { say "commit $short failed before ($(state failed-reason)); waiting for a new commit or --force"; exit 0; }
  fi
  host_guard "$force"
  LOG="$LOGS/$(date +%Y%m%d-%H%M%S)-$short.log"; exec > >(tee -a "$LOG") 2>&1
  say "updating Development to main $short (build $BUILD)"
  local prev; prev="$(current_runtime 2>/dev/null || true)"

  # 1. snapshot
  rm -rf "$rt.partial"; mkdir -p "$rt.partial"
  # A file, not a pipe: under pipefail a tar that stops at the end-of-archive marker can SIGPIPE git archive.
  { git -C "$REPO" archive -o "$rt.partial.tar" "$SHA" && tar -x -f "$rt.partial.tar" -C "$rt.partial"; } ||
    { rm -f "$rt.partial.tar"; fail snapshot "git archive failed"; }
  rm -f "$rt.partial.tar"
  for f in .env.local services/identity-api/.env; do
    [[ -f "$REPO/$f" ]] && { cp -p "$REPO/$f" "$rt.partial/$f"; chmod 600 "$rt.partial/$f"; }
  done
  printf '%s\n' "$SHA" >"$rt.partial/REVISION"
  export PATH="$(ruby_path "$rt.partial"):$PATH"   # this commit's pinned Ruby
  [[ -x "$(ruby_path "$rt.partial")/ruby" ]] || fail snapshot "Ruby $(cat "$rt.partial/.ruby-version") is not installed (mise install ruby@$(cat "$rt.partial/.ruby-version"))"
  deps "$rt.partial"
  (cd "$rt.partial" && bin/link >/dev/null && yarn build >/dev/null && yarn build:css >/dev/null) || fail snapshot "web asset build failed"
  rm -rf "$rt"; mv "$rt.partial" "$rt"

  # 2. validate (the Universal typecheck and bundle run inside the Tauri build)
  (cd "$rt" && RAILS_ENV=development bin/rails zeitwerk:check >/dev/null) || fail validate "Rails eager-load check failed"

  # 3. migrate
  migrate "$rt" "$prev"

  # 4. build
  local built; built="$(build_app "$rt" "$SHA" "$BUILD")"

  # 5. services
  services_lock
  ln -sfn "$rt" "$RUNTIMES/current.new" && mv -fh "$RUNTIMES/current.new" "$RUNTIMES/current"
  start_services "$rt"
  if ! healthy "$rt"; then
    if [[ -n "$prev" && -d "$prev" ]]; then ln -sfn "$prev" "$RUNTIMES/current"; start_services "$prev"; healthy "$prev" || true; fi
    fail services "Development Web did not come up from $short; previous snapshot restarted"
  fi
  services_unlock

  # 6. install
  install_app "$built" "$SHA" "$BUILD"
  setstate deployed "$SHA"; setstate failed-sha ""; setstate failed-reason ""
  # Keep the new and previous snapshots. snapshots() never lists the runtime/current symlink: a `*/` glob
  # matched it, and removing it left `tick` with nothing to restart after a crash or reboot.
  snapshots | grep -vxF -e "$rt" -e "${prev:-NONE}" | while read -r d; do rm -rf "$d"; done || true
  [[ "$(readlink "$RUNTIMES/current")" == "$rt" ]] || fail services "runtime/current does not point at $rt after cleanup"
  refresh_agent_copy
  say "Development is at $short: Web from $rt, Dev.app build $BUILD"
  [[ -n "$(state staged-build)" ]] || notify "Updated to build $BUILD" "Development Web and BillieWeather Dev run commit ${SHA:0:8}."
  again
}

tick() {  # no repository access: only the deployed snapshot and staged bundle
  # A running update holds lock.d for minutes: then skip only the deferred install, never service recovery.
  if take_lock "$BASE/lock.d" try; then finish_staged; drop_lock "$BASE/lock.d"; fi
  services_lock
  local rt down="" began failures next; LOG="$LOGS/agent.log"
  rt="$(current_runtime)" || { say "no deployed snapshot to restart (runtime/current and deployed state do not match a snapshot); waiting for the next commit or 'run --force'"; exit 0; }
  if web_ok && identity_ok && [[ "$(cwd_of "$(pid_on 3000)")" == "$rt" ]]; then setstate recovery-failures 0; exit 0; fi
  failures="$(state recovery-failures)"; failures="${failures:-0}"; next="$(state recovery-next)"
  if (( failures > 0 )) && [[ "$next" =~ ^[0-9]+$ ]] && (( $(date +%s) < next )); then exit 0; fi  # backing off
  # A supervisor that restarted its service within the last 2 minutes is still bringing it up: leave it.
  for name in rails identity; do
    if [[ "$name" == rails ]] && web_ok && [[ "$(cwd_of "$(pid_on 3000)")" == "$rt" ]]; then continue; fi
    if [[ "$name" == identity ]] && identity_ok; then continue; fi
    if tmux has-session -t "$(service_session "$name")" 2>/dev/null && [[ -d "$BASE/run/$name.lock" ]] &&
       find "$RECOVERY_LOG" -mmin -2 2>/dev/null | grep -q . && tail -20 "$RECOVERY_LOG" | grep -q "$name: starting"; then continue; fi
    down="$down $name"
  done
  began=$(date +%s)
  if [[ -n "$down" ]]; then
    say "Development services down:$down; restarting from ${rt##*/}"; event "tick: restarting$down from ${rt##*/}"
    for name in $down; do start_service "$name" "$rt"; done
  fi
  if healthy "$rt" 120; then
    event "tick: healthy after $(( $(date +%s) - began )) s${down:+ (restarted$down)}"; setstate recovery-failures 0
  else
    failures=$((failures + 1)); next=$(( 60 * (1 << (failures > 4 ? 4 : failures - 1)) ))
    setstate recovery-failures "$failures"; setstate recovery-next "$(( $(date +%s) + next ))"
    event "tick: still unhealthy after 120 s (attempt $failures); next attempt in $next s"
    say "services for ${rt##*/} do not come up (attempt $failures); retrying in $next s. See $RECOVERY_LOG, $LOGS/rails.log, $LOGS/identity.log"
    notify "Development services are down" "Recovery attempt $failures failed; retrying in $next s."
    exit 1
  fi
}

status() {
  local d; d="$(state deployed)"
  echo "committed main:     $(git -C "$REPO" rev-parse refs/heads/main) (build $(git -C "$REPO" rev-list --count refs/heads/main))"
  echo "deployed:           ${d:-none}"
  echo "runtime/current:    $(readlink "$RUNTIMES/current" 2>/dev/null || echo 'MISSING (tick relinks it from the deployed state)')"
  echo "Dev.app:            build $(plist "$DEST" CFBundleVersion), embeds deployed commit: $(embeds "$DEST" "$d" && echo yes || echo no)"
  echo "staged install:     $(state staged-build | sed 's/^$/none/')"
  echo "Web :3000:          $(curl -fsS -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/up 2>/dev/null || echo down) from $(cwd_of "$(pid_on 3000)" 2>/dev/null)"
  echo "identity :8100:     $(curl -fsS -o /dev/null -w '%{http_code}' http://127.0.0.1:8100/health 2>/dev/null || echo down)"
  echo "last failure:       $(state failed-reason | sed 's/^$/none/')"
  echo "frozen:             $(freeze_description || echo no)"
  echo "deferred update:    $(state deferred | sed 's/^$/none/')"
  echo "agent (tick):       $(launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 && echo loaded || echo 'not loaded'), every 60 s and at login"
  echo "supervisors:        rails $([[ -d "$BASE/run/rails.lock" ]] && echo up || echo down), identity $([[ -d "$BASE/run/identity.lock" ]] && echo up || echo down)"
  echo "recovery failures:  $(state recovery-failures | sed 's/^$/0/')"
  echo "last recovery:      $(tail -1 "$LOGS/recovery.log" 2>/dev/null || echo none)"
  echo "commit trigger:     $([[ "$(git -C "$REPO" config --get core.hooksPath)" == .githooks ]] && echo 'on (.githooks/reference-transaction)' || echo off)"
  echo "Stable (untouched): $(plist "$STABLE_APP" CFBundleShortVersionString) build $(plist "$STABLE_APP" CFBundleVersion)"
}

install_agent() {
  local dst="$HOME/Library/LaunchAgents/$LABEL.plist"
  [[ "$(git -C "$REPO" config --get core.hooksPath)" == .githooks ]] || git -C "$REPO" config core.hooksPath .githooks
  mkdir -p "$HOME/Library/LaunchAgents" "$BASE/bin"
  cp "$REPO/ops/dev-update.sh" "$BASE/bin/dev-update.sh"; chmod 700 "$BASE/bin/dev-update.sh"
  sed -e "s#__BIN__#$BASE/bin/dev-update.sh#g" -e "s#__HOME__#$HOME#g" \
    "$REPO/ops/launchd/$LABEL.plist.template" >"$dst"
  plutil -lint "$dst" >/dev/null
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$dst"
  echo "loaded $LABEL ($dst)"
}

case "${1:-status}" in
  run) MODE=run; run "${2:-}" ;;
  tick) tick ;;
  status) status ;;
  supervise) supervise "$2" "$3" ;;
  judge) shift; judge "$@" ;;
  freeze) shift; freeze_updates "$@" ;;
  unfreeze) rm -f "$BASE/freeze"; echo "updates unfrozen; ops/dev-update.sh run builds the current main" ;;   # (internal) the migration verdict `run` uses; no database, no side effects
  install-agent) install_agent ;;
  remove-agent) launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true; rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"; echo removed ;;
  *) sed -n 2,7p "$0"; exit 2 ;;
esac
