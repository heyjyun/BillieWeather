#!/usr/bin/env bash
# Local PostgreSQL 18 cluster for Development, Test and per-agent campaign databases.
# Owned by the current user; NOT the Production cluster (port 5433, /Library/BillieWeather/production).
# Neon is reserved for the Production standby. Details: docs/campaigns/local-first-production/DEV_DATABASES.md
#
#   devdb.sh init | start | stop | status | launchagent [print|install]
#   devdb.sh create <name> | clone <src> <dst> | reset <name> | seed <name> | drop <name> | list | url <name> [--password]
#   devdb.sh create-agent <label> [--ttl-hours N] [--test] | gc
#   devdb.sh import-neon-dev <target-db> [--replace]      (read-only from Neon `development`)
#
# Environment: BILLIE_DEVDB_HOME (default ~/.billieweather-dev/postgres), BILLIE_DEVDB_PORT (default 5434),
# BILLIE_DEVDB_PGBIN (default Homebrew postgresql@18), BILLIE_DEVDB_REPO (for seed).
# Secrets: the cluster password lives in $HOME_DIR/password and $HOME_DIR/pgpass (mode 600), never printed.
set -euo pipefail

HOME_DIR="${BILLIE_DEVDB_HOME:-$HOME/.billieweather-dev/postgres}"
PORT="${BILLIE_DEVDB_PORT:-5434}"
PGBIN="${BILLIE_DEVDB_PGBIN:-/opt/homebrew/opt/postgresql@18/bin}"
REPO="${BILLIE_DEVDB_REPO:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)}"
PROD_PORT="${BILLIE_PRODUCTION_PG_PORT:-5433}"
DATA="$HOME_DIR/data"; SOCK="$HOME_DIR/run"; LOG="$HOME_DIR/postgres.log"
ROLE="$(id -un)"
LABEL=com.billieweather.devdb
TTL_DEFAULT_HOURS="${BILLIE_DEVDB_TTL_HOURS:-72}"

fail() { echo "devdb: $*" >&2; exit 1; }
say() { echo "devdb: $*"; }

# ---- guards -------------------------------------------------------------------------------------------
guard() {
  local v
  for v in PGHOST PGHOSTADDR PGSERVICE PGSERVICEFILE PGPORT PGDATABASE PGUSER; do
    case "$v" in
      PGHOST) [[ -z "${PGHOST:-}" || "$PGHOST" == localhost || "$PGHOST" == 127.0.0.1 || "$PGHOST" == ::1 || "$PGHOST" == "$SOCK" ]] \
              || fail "refusing: PGHOST=$PGHOST is not this cluster's local socket" ;;
      PGPORT) [[ -z "${PGPORT:-}" || "$PGPORT" == "$PORT" ]] || fail "refusing: PGPORT=$PGPORT is not the devdb port $PORT" ;;
      *) [[ -z "${!v:-}" ]] || fail "refusing: $v is set in the environment" ;;
    esac
  done
  [[ "$PORT" =~ ^[0-9]+$ && "$PORT" -ge 1024 && "$PORT" -le 65535 ]] || fail "invalid port $PORT"
  [[ "$PORT" != "$PROD_PORT" ]] || fail "refusing: port $PORT is the Production cluster port"
  case "$HOME_DIR" in /Library/BillieWeather*|*/production*|*/Production*) fail "refusing: $HOME_DIR looks like the Production cluster" ;; esac
  [[ -x "$PGBIN/initdb" ]] || fail "PostgreSQL 18 binaries not found in $PGBIN (brew install postgresql@18)"
  [[ "$(echo ${#SOCK})" -lt 90 ]] || fail "socket directory path too long ($SOCK); set a shorter BILLIE_DEVDB_HOME"
  unset PGHOST PGHOSTADDR PGSERVICE PGSERVICEFILE PGPORT PGDATABASE PGUSER PGPASSWORD PGOPTIONS PGPASSFILE
  export PGPASSFILE="$HOME_DIR/pgpass"
}
# Only a server whose data_directory is ours may be used (catches a foreign server squatting on the port).
check_server() {
  running || fail "cluster is not running (devdb.sh start)"
  local d; d="$(P -d postgres -Atc 'SHOW data_directory')"
  [[ "$(cd "$d" && pwd -P)" == "$(cd "$DATA" && pwd -P)" ]] || fail "server on port $PORT is not the devdb cluster"
}
P() { "$PGBIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCK" -p "$PORT" -U "$ROLE" "$@"; }
running() { "$PGBIN/pg_isready" -q -h "$SOCK" -p "$PORT"; }

valid_name() {
  [[ "$1" =~ ^[a-z][a-z0-9_]{0,62}$ ]] || fail "invalid database name '$1' (lowercase letters, digits, _)"
  case "$1" in postgres|template0|template1) fail "'$1' is a system database" ;; esac
}
not_production() { [[ "$1" != *prod* ]] || fail "refusing: '$1' is named like production"; }
meta() {  # kind label created expires
  printf 'billie-devdb {"kind":"%s","label":"%s","created":%s,"expires":%s}' "$1" "$2" "$(date +%s)" "$3"
}
set_meta() { P -d postgres -c "COMMENT ON DATABASE \"$1\" IS '$2'"; }
db_exists() { [[ "$(P -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='$1'")" == 1 ]]; }
need_db() { db_exists "$1" || fail "no database '$1'"; }
managed() { [[ "$(P -d postgres -Atc "SELECT coalesce(shobj_description(oid,'pg_database'),'') LIKE 'billie-devdb %' FROM pg_database WHERE datname='$1'")" == t ]]; }

# ---- lifecycle ----------------------------------------------------------------------------------------
cmd_init() {
  [[ ! -e "$DATA/PG_VERSION" ]] || { say "already initialised at $DATA"; return 0; }
  umask 077; mkdir -p "$HOME_DIR" "$SOCK"; chmod 700 "$HOME_DIR" "$SOCK"
  local pw; pw="$(openssl rand -hex 20)"
  printf '%s' "$pw" >"$HOME_DIR/password"; chmod 600 "$HOME_DIR/password"
  printf '%s:%s:*:%s:%s\n%s:%s:*:%s:%s\n' "$SOCK" "$PORT" "$ROLE" "$pw" "127.0.0.1" "$PORT" "$ROLE" "$pw" >"$HOME_DIR/pgpass"
  chmod 600 "$HOME_DIR/pgpass"
  "$PGBIN/initdb" -D "$DATA" -U "$ROLE" -E UTF8 --locale=en_US.UTF-8 --pwfile="$HOME_DIR/password" \
    --auth-local=scram-sha-256 --auth-host=scram-sha-256 >/dev/null
  cat >>"$DATA/postgresql.conf" <<CONF

# --- BillieWeather devdb (local only; never the Production cluster) ---
port = $PORT
listen_addresses = '127.0.0.1'
unix_socket_directories = '$SOCK'
unix_socket_permissions = 0700
password_encryption = scram-sha-256
max_connections = 200
shared_buffers = 256MB
synchronous_commit = off
log_min_duration_statement = 2000
CONF
  # Replace any permissive host rules with loopback-only scram.
  cat >"$DATA/pg_hba.conf" <<HBA
local   all   all                     scram-sha-256
host    all   all   127.0.0.1/32      scram-sha-256
HBA
  say "initialised $DATA (port $PORT, 127.0.0.1 + unix socket $SOCK, scram-sha-256)"
}
cmd_start() {
  [[ -e "$DATA/PG_VERSION" ]] || fail "not initialised (devdb.sh init)"
  if running; then say "already running"; return 0; fi
  "$PGBIN/pg_ctl" -D "$DATA" -l "$LOG" -w -t 60 start >/dev/null
  check_server; say "running on port $PORT"
}
cmd_stop() {
  [[ -e "$DATA/PG_VERSION" ]] || { say "not initialised"; return 0; }
  "$PGBIN/pg_ctl" -D "$DATA" -m fast -w -t 60 stop >/dev/null 2>&1 || say "not running"
}
cmd_status() {
  if [[ ! -e "$DATA/PG_VERSION" ]]; then echo "not initialised ($DATA)"; return 3; fi
  if running; then check_server; echo "running port=$PORT socket=$SOCK data=$DATA version=$(P -d postgres -Atc 'SHOW server_version')"
  else echo "stopped data=$DATA port=$PORT"; return 3; fi
}
cmd_launchagent() {
  local plist; plist="$(sed -e "s#@LABEL@#$LABEL#g" -e "s#@PGBIN@#$PGBIN#g" -e "s#@DATA@#$DATA#g" -e "s#@LOG@#$HOME_DIR/launchd.log#g" \
    "$(dirname "${BASH_SOURCE[0]}")/com.billieweather.devdb.plist.template")"
  if [[ "${1:-print}" == install ]]; then
    local dest="$HOME/Library/LaunchAgents/$LABEL.plist"
    printf '%s\n' "$plist" >"$dest"; chmod 644 "$dest"
    say "wrote $dest (NOT loaded). Stop the manual server first, then: launchctl bootstrap gui/$(id -u) $dest"
  else printf '%s\n' "$plist"; fi
}

# ---- databases ----------------------------------------------------------------------------------------
cmd_create() {  # name [kind] [label] [expires]
  local n="$1" kind="${2:-dev}" label="${3:-$1}" exp="${4:-0}"
  valid_name "$n"; check_server
  db_exists "$n" && fail "database '$n' already exists"
  P -d postgres -c "CREATE DATABASE \"$n\" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'en_US.UTF-8' LC_CTYPE 'en_US.UTF-8'"
  set_meta "$n" "$(meta "$kind" "$label" "$exp")"
  say "created $n"
}
cmd_clone() {
  local src="$1" dst="$2"; valid_name "$src"; valid_name "$dst"; not_production "$dst"; check_server
  need_db "$src"; db_exists "$dst" && fail "database '$dst' already exists"
  if P -d postgres -c "CREATE DATABASE \"$dst\" TEMPLATE \"$src\"" 2>/dev/null; then say "cloned $src -> $dst (template)"
  else  # source has open connections: fall back to dump|restore
    P -d postgres -c "CREATE DATABASE \"$dst\" TEMPLATE template0 ENCODING 'UTF8'"
    "$PGBIN/pg_dump" -Fc -h "$SOCK" -p "$PORT" -U "$ROLE" "$src" \
      | "$PGBIN/pg_restore" --no-owner --no-acl --exit-on-error -h "$SOCK" -p "$PORT" -U "$ROLE" -d "$dst"
    say "cloned $src -> $dst (pg_dump|pg_restore)"
  fi
  set_meta "$dst" "$(meta clone "$src" 0)"
}
cmd_drop() {
  local n="$1"; valid_name "$n"; not_production "$n"; check_server; need_db "$n"
  P -d postgres -c "DROP DATABASE \"$n\" WITH (FORCE)"; say "dropped $n"
}
cmd_reset() {
  local n="$1"; valid_name "$n"; not_production "$n"; check_server; need_db "$n"
  local m; m="$(P -d postgres -Atc "SELECT coalesce(shobj_description(oid,'pg_database'),'') FROM pg_database WHERE datname='$n'")"
  P -d postgres -c "DROP DATABASE \"$n\" WITH (FORCE)"
  P -d postgres -c "CREATE DATABASE \"$n\" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'en_US.UTF-8' LC_CTYPE 'en_US.UTF-8'"
  [[ "$m" == billie-devdb* ]] && set_meta "$n" "$m"
  say "reset $n (empty; run seed to load schema and synthetic data)"
}
cmd_seed() {  # loads db/schema.rb and the synthetic db/seeds/*.rb for the matching Rails env
  local n="$1" renv=development; valid_name "$n"; not_production "$n"; check_server; need_db "$n"
  [[ "$n" == *_test || "$n" =~ _test[0-9a-z_]*$ ]] && renv=test
  [[ -f "$REPO/db/seeds.rb" ]] || fail "repo not found at $REPO (BILLIE_DEVDB_REPO)"
  local url runner=(); url="$(cmd_url "$n" --password)"
  command -v mise >/dev/null && runner=(mise exec --)   # repo toolchain (ruby/node) comes from mise.toml
  (cd "$REPO" && env -u PGPASSFILE -u BILLIE_DB_HOST -u BILLIE_DB_NAME -u BILLIE_DB_TARGET_ID -u PRIMARY_DATABASE_URL \
    BILLIE_DB_ENV=local RAILS_ENV="$renv" DATABASE_URL="$url" DATABASE_URL_UNPOOLED="$url" \
    DISABLE_DATABASE_ENVIRONMENT_CHECK=1 ${runner[@]+"${runner[@]}"} bin/rails db:schema:load db:seed) || fail "rails seed failed"
  say "seeded $n with the repository's synthetic $renv seeds"
}
cmd_list() {
  check_server
  P -d postgres -Atc "SELECT datname, pg_size_pretty(pg_database_size(datname)), coalesce(shobj_description(oid,'pg_database'),'') FROM pg_database WHERE NOT datistemplate AND datname<>'postgres' ORDER BY 1" | tr '|' '\t'
}
cmd_url() {  # no password by default: libpq reads PGPASSFILE=$HOME_DIR/pgpass
  local n="$1"; valid_name "$n"
  if [[ "${2:-}" == --password ]]; then
    [[ -f "$HOME_DIR/password" && "$(stat -f %Lp "$HOME_DIR/password")" == 600 ]] || fail "password file missing or not mode 600"
    echo "postgresql://$ROLE:$(cat "$HOME_DIR/password")@127.0.0.1:$PORT/$n"
  else echo "postgresql://$ROLE@/$n?host=$SOCK&port=$PORT"; fi
}
cmd_create_agent() {
  local label="$1" ttl="$TTL_DEFAULT_HOURS" test=0; shift
  [[ "$label" =~ ^[a-z0-9]{3,32}$ ]] || fail "label must be 3-32 lowercase letters/digits (e.g. claude-190ddcd1 -> claude190ddcd1)"
  while [[ $# -gt 0 ]]; do case "$1" in --ttl-hours) ttl="$2"; shift 2 ;; --test) test=1; shift ;; *) fail "unknown option $1" ;; esac; done
  [[ "$ttl" =~ ^[0-9]+$ && "$ttl" -ge 1 ]] || fail "bad ttl"
  # Rails and identity-api accept a local database only when it ends in _development or _test.
  local exp=$(( $(date +%s) + ttl * 3600 )) n="billie_agent_${label}_development"
  cmd_create "$n" agent "$label" "$exp"; P -d "$n" -c "CREATE SCHEMA IF NOT EXISTS identity"
  if [[ $test == 1 ]]; then cmd_create "billie_agent_${label}_test" agent "$label" "$exp"; P -d "billie_agent_${label}_test" -c "CREATE SCHEMA IF NOT EXISTS identity"; fi
  say "agent databases for '$label' expire in ${ttl}h (devdb.sh gc removes them)"
}
cmd_gc() {
  check_server; local n now; now="$(date +%s)"
  while IFS= read -r n; do
    [[ -n "$n" ]] || continue; not_production "$n"; P -d postgres -c "DROP DATABASE \"$n\" WITH (FORCE)"; say "gc dropped expired $n"
  done < <(P -d postgres -Atc "SELECT datname FROM pg_database WHERE shobj_description(oid,'pg_database') LIKE 'billie-devdb {\"kind\":\"agent\"%' AND substring(shobj_description(oid,'pg_database') from '\"expires\":([0-9]+)')::bigint < $now")
}

# ---- Neon development -> local (read-only on Neon) ---------------------------------------------------------
# Constants mirror ops/neon-dev-env.sh. The Production project/endpoint are refused. Credentials stay in
# shell variables and the environment of the child processes; nothing is printed or written.
cmd_import_neon_dev() {
  local target="$1" replace="${2:-}"; valid_name "$target"; not_production "$target"; check_server
  local PROJECT_ID=odd-firefly-71205607 BRANCH_ID=br-tiny-brook-besd7lsc DEV_HOST=ep-old-surf-be0dnct5.c-9.us-east-2.aws.neon.tech
  local ROLE_N=billie_development_owner DB_N=billieweather_development PROD_PROJECT=sparkling-sun-34139417
  [[ "$PROJECT_ID" != "$PROD_PROJECT" ]] || fail "production project refused"
  command -v neon >/dev/null || fail "neon CLI missing"; neon me >/dev/null 2>&1 || fail "not signed in to Neon (neon auth)"
  if db_exists "$target"; then [[ "$replace" == --replace ]] || fail "'$target' exists (use --replace)"; managed "$target" || fail "'$target' is not a devdb-managed database"; fi
  local direct; direct="$(neon connection-string "$BRANCH_ID" --project-id "$PROJECT_ID" --role-name "$ROLE_N" --database-name "$DB_N" --ssl verify-full)"
  local host user pass db
  { read -r host; read -r user; read -r pass; read -r db; } < <(DIRECT="$direct" python3 -c '
import os, urllib.parse as u
p = u.urlparse(os.environ["DIRECT"]); print(p.hostname); print(p.username); print(u.unquote(p.password or "")); print(p.path.lstrip("/"))')
  unset direct
  [[ "$host" == "$DEV_HOST" && "$user" == "$ROLE_N" && "$db" == "$DB_N" ]] || fail "unexpected Neon connection metadata"
  local work; work="$(mktemp -d "${TMPDIR:-/tmp}/devdb-import.XXXXXX")"; chmod 700 "$work"
  trap 'rm -rf "$work"' RETURN
  N() { PGPASSWORD="$pass" PGSSLMODE=verify-full PGSSLROOTCERT=/etc/ssl/cert.pem PGOPTIONS='-c default_transaction_read_only=on' \
        "$PGBIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$host" -U "$user" -d "$db" "$@"; }
  local marker; marker="$(N -Atc "SELECT environment FROM billie_release.target WHERE singleton")"
  [[ "$marker" == development ]] || fail "Neon marker is '$marker', expected development"
  say "Neon: $(N -Atc "SELECT 'PG '||current_setting('server_version')||', '||pg_size_pretty(pg_database_size(current_database()))")"
  local exts; exts="$(N -Atc "SELECT string_agg(extname,',' ORDER BY 1) FROM pg_extension")"; say "Neon extensions: $exts"
  PGPASSWORD="$pass" PGSSLMODE=verify-full PGSSLROOTCERT=/etc/ssl/cert.pem "$PGBIN/pg_dump" -Fc --no-owner --no-acl -h "$host" -U "$user" -d "$db" -f "$work/dev.dump"
  say "dump size: $(du -h "$work/dev.dump" | cut -f1)"
  if db_exists "$target"; then P -d postgres -c "DROP DATABASE \"$target\" WITH (FORCE)"; fi
  P -d postgres -c "CREATE DATABASE \"$target\" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'en_US.UTF-8' LC_CTYPE 'en_US.UTF-8'"
  set_meta "$target" "$(meta import neon-development 0)"
  # Extensions Neon has but the local server may lack are reported; restore errors are non-fatal only for
  # extension/comment/neon-specific objects, anything else fails the import.
  local rlog="$work/restore.log" rc=0
  "$PGBIN/pg_restore" --no-owner --no-acl -h "$SOCK" -p "$PORT" -U "$ROLE" -d "$target" "$work/dev.dump" 2>"$rlog" || rc=$?
  if [[ $rc -ne 0 ]]; then
    say "pg_restore reported problems (first lines, no row data):"; grep -E '^pg_restore: error' "$rlog" | head -10 | cut -c1-200 >&2 || true
    fail "restore into $target failed; database kept for inspection"
  fi
  # Verification: identical exact row counts on both sides for every user table.
  local sql='SELECT string_agg(format($$SELECT %L AS t, count(*) AS n FROM %I.%I$$, schemaname||'"'.'"'||tablename, schemaname, tablename), $$ UNION ALL $$ ORDER BY 1) FROM pg_tables WHERE schemaname NOT IN ('"'pg_catalog','information_schema'"') AND schemaname NOT LIKE '"'pg_toast%'"''
  local q; q="$(N -Atc "$sql")"
  N -Atc "$q ORDER BY 1" >"$work/neon.counts"
  P -d "$target" -Atc "$q ORDER BY 1" >"$work/local.counts"
  local tables rows; tables="$(wc -l <"$work/neon.counts" | tr -d ' ')"; rows="$(awk -F'|' '{s+=$2} END{print s+0}' "$work/neon.counts")"
  if diff -q "$work/neon.counts" "$work/local.counts" >/dev/null; then say "row counts identical: $tables tables, $rows rows"
  else diff "$work/neon.counts" "$work/local.counts" | head -20 >&2; fail "row count mismatch between Neon and $target"; fi
  say "largest tables: $(sort -t'|' -k2 -nr "$work/neon.counts" | head -5 | tr '\n' ' ')"
  # The checks ops/dev-update.sh and the apps rely on, evaluated locally.
  say "local size: $(P -d postgres -Atc "SELECT pg_size_pretty(pg_database_size('$target'))")"
  say "marker row: $(P -d "$target" -Atc "SELECT environment||' '||target_id FROM billie_release.target WHERE singleton")"
  say "schema_migrations: $(P -d "$target" -Atc "SELECT count(*)||' rows, max '||max(version) FROM public.schema_migrations") ; identity: $(P -d "$target" -Atc "SELECT count(*) FROM identity.schema_migrations" 2>/dev/null || echo absent) migrations"
  say "sequences: $(P -d "$target" -Atc "SELECT count(*) FROM pg_sequences")"
  say "import OK into $target"
}

# ---- dispatch -----------------------------------------------------------------------------------------
guard
c="${1:-help}"; shift || true
case "$c" in
  init) cmd_init ;; start) cmd_start ;; stop) cmd_stop ;; status) cmd_status ;;
  launchagent) cmd_launchagent "$@" ;;
  create) [[ $# -eq 1 ]] || fail "usage: create <name>"; cmd_create "$1" ;;
  clone) [[ $# -eq 2 ]] || fail "usage: clone <src> <dst>"; cmd_clone "$@" ;;
  reset) [[ $# -eq 1 ]] || fail "usage: reset <name>"; cmd_reset "$1" ;;
  seed) [[ $# -eq 1 ]] || fail "usage: seed <name>"; cmd_seed "$1" ;;
  drop) [[ $# -eq 1 ]] || fail "usage: drop <name>"; cmd_drop "$1" ;;
  list) cmd_list ;;
  url) [[ $# -ge 1 ]] || fail "usage: url <name> [--password]"; cmd_url "$@" ;;
  create-agent) [[ $# -ge 1 ]] || fail "usage: create-agent <label>"; cmd_create_agent "$@" ;;
  gc) cmd_gc ;;
  import-neon-dev) [[ $# -ge 1 ]] || fail "usage: import-neon-dev <target-db> [--replace]"; cmd_import_neon_dev "$@" ;;
  *) sed -n 2,12p "$0"; exit 2 ;;
esac
