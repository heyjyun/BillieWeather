#!/bin/bash
# PostgreSQL 18 Production cluster for local-first Production.
#   database/cluster.sh init     create/repair the cluster in $BASE/pgdata (idempotent), roles, database, schemas
#   database/cluster.sh tune     rewrite $BASE/pgdata/billie.conf from the detected RAM/cores and reload
#   database/cluster.sh check    verify the hardening and tuning (exit 1 on any failure)
#   database/cluster.sh start|stop   pg_ctl helpers (the supervised path is the LaunchDaemon)
# Run as the user that owns pgdata (_billieprod in Production, the current user in a scratch base):
#   sudo -u _billieprod env BILLIE_PROD_BASE=/Library/BillieWeather/production .../database/cluster.sh init
# Environment: BILLIE_PROD_BASE, BILLIE_PROD_PG_PORT (5433), BILLIE_PROD_DB_NAME (billie_production), BILLIE_PG_BIN.
# Compatible with macOS /bin/bash 3.2.  No password is printed or placed on a command line; role passwords are
# generated once and stored only in $BASE/state/pgpass (0600), which libpq reads.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LP="$(cd "$HERE/.." && pwd)"
BASE="${BILLIE_PROD_BASE:-/Library/BillieWeather/production}"
PORT="${BILLIE_PROD_PG_PORT:-5433}"
DB="${BILLIE_PROD_DB_NAME:-billie_production}"
PGDATA="$BASE/pgdata"; RUN="$BASE/run"; LOGS="$BASE/logs/postgres"; PGPASS="$BASE/state/pgpass"
SUPER="$(id -un)"
export LC_ALL="${LC_ALL:-en_US.UTF-8}" LANG="${LANG:-en_US.UTF-8}"
PGBIN="${BILLIE_PG_BIN:-}"
if [[ -z "$PGBIN" ]]; then
  for d in /opt/homebrew/opt/postgresql@18/bin /usr/local/opt/postgresql@18/bin; do [[ -x "$d/initdb" ]] && PGBIN="$d" && break; done
fi
[[ -x "$PGBIN/initdb" ]] || { echo "PostgreSQL 18 binaries not found (brew install postgresql@18)" >&2; exit 1; }
"$PGBIN/postgres" --version | grep -q ') 18\.' || { echo "need PostgreSQL 18, found: $("$PGBIN/postgres" --version)" >&2; exit 1; }
say() { echo "cluster: $*"; }
psqls() { PGOPTIONS="-c client_min_messages=warning" "$PGBIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$RUN" -p "$PORT" -U "$SUPER" "$@"; }
running() { "$PGBIN/pg_ctl" status -D "$PGDATA" >/dev/null 2>&1; }

sock_check() {
  local p="$RUN/.s.PGSQL.$PORT"
  (( ${#p} <= 100 )) || { echo "unix socket path too long (${#p} > 100): $p; use a shorter BILLIE_PROD_BASE" >&2; exit 1; }
}

write_conf() {
  local sz; sz="$("${SIZING_PY:-python3}" -I "$LP/lib/billie_prod/sizing.py" | sed -E 's/^export ([A-Z_]+)="\$\{[A-Z_]+:-([0-9]+)\}"$/\1=\2/')"
  local k v; for line in $sz; do k="${line%%=*}"; v="${line#*=}"; eval "$k=$v"; done
  local tmp="$PGDATA/billie.conf.tmp"
  cat >"$tmp" <<CONF
# Managed by ops/local-production/database/cluster.sh (tune). Edit via that script; hand edits are overwritten.
listen_addresses = '127.0.0.1'
port = $PORT
unix_socket_directories = '$RUN'
unix_socket_permissions = 0770
max_connections = $PG_MAX_CONNECTIONS
password_encryption = scram-sha-256
shared_buffers = ${PG_SHARED_BUFFERS_MB}MB
effective_cache_size = ${PG_EFFECTIVE_CACHE_MB}MB
work_mem = ${PG_WORK_MEM_MB}MB
maintenance_work_mem = ${PG_MAINTENANCE_WORK_MEM_MB}MB
random_page_cost = 1.1
# durability (macOS: fsync_writethrough is the only truly durable method; keep the default unless measured)
fsync = on
synchronous_commit = on
full_page_writes = on
# WAL, logical decoding for the Neon standby applier, and growth guards
wal_level = logical
max_wal_senders = 6
max_replication_slots = 6
max_slot_wal_keep_size = 4GB
wal_compression = on
max_wal_size = 2GB
min_wal_size = 256MB
checkpoint_timeout = 15min
checkpoint_completion_target = 0.9
# logging with rotation: 7 daily files, truncated on reuse, 100 MB cap
logging_collector = on
log_directory = '$LOGS'
log_filename = 'postgresql-%a.log'
log_file_mode = 0640
log_truncate_on_rotation = on
log_rotation_age = 1d
log_rotation_size = 100MB
log_min_duration_statement = 1000
log_checkpoints = on
log_lock_waits = on
log_temp_files = 10MB
log_autovacuum_min_duration = 5s
log_line_prefix = '%m [%p] %q%u@%d '
# idle and dead-peer handling
idle_in_transaction_session_timeout = 5min
idle_session_timeout = 1h
tcp_keepalives_idle = 60
tcp_keepalives_interval = 10
tcp_keepalives_count = 6
lock_timeout = 0
timezone = 'UTC'
log_timezone = 'UTC'
CONF
  mv "$tmp" "$PGDATA/billie.conf"
}

write_hba() {
  cat >"$PGDATA/pg_hba.conf" <<HBA
# Local only. Managed by cluster.sh. The cluster owner (OS user $SUPER) is superuser over the socket via peer
# authentication and has no password; everybody else needs scram-sha-256. Nothing listens beyond 127.0.0.1.
local   all   $SUPER                 peer
local   all   all                    scram-sha-256
host    all   all   127.0.0.1/32     scram-sha-256
host    all   all   ::1/128          scram-sha-256
HBA
}

pw_for() {  # existing password from pgpass, else a new one
  local role="$1" p=""
  [[ -f "$PGPASS" ]] && p="$(awk -F: -v r="$role" '$4==r {print $5; exit}' "$PGPASS")"
  [[ -n "$p" ]] && { echo "$p"; return; }
  openssl rand -hex 24
}

cmd_init() {
  sock_check
  mkdir -p "$RUN" "$LOGS" "$BASE/state" "$BASE/backups"
  chmod 0770 "$RUN" 2>/dev/null || true
  if [[ ! -f "$PGDATA/PG_VERSION" ]]; then
    mkdir -p "$PGDATA"; chmod 0700 "$PGDATA"
    say "initdb (UTF8, en_US.UTF-8, data checksums, scram-sha-256)"
    "$PGBIN/initdb" -D "$PGDATA" -U "$SUPER" --encoding=UTF8 --locale=en_US.UTF-8 --data-checksums \
      --auth-local=peer --auth-host=scram-sha-256 >/dev/null
  fi
  chmod 0700 "$PGDATA"
  write_conf; write_hba
  grep -q "include_if_exists = 'billie.conf'" "$PGDATA/postgresql.conf" || printf "\ninclude_if_exists = 'billie.conf'\n" >> "$PGDATA/postgresql.conf"
  local started=0
  if ! running; then
    "$PGBIN/pg_ctl" start -D "$PGDATA" -w -t 60 -l "$LOGS/init.log" >/dev/null; started=1
  fi
  local rp ip mp
  rp="$(pw_for billie_rails_runtime)"; ip="$(pw_for billie_identity_runtime)"; mp="$(pw_for billie_migrator)"
  # passwords go in through stdin only
  psqls -d postgres <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='billie_migrator') THEN CREATE ROLE billie_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 5; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='billie_rails_runtime') THEN CREATE ROLE billie_rails_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 40; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='billie_identity_runtime') THEN CREATE ROLE billie_identity_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 12; END IF;
END \$\$;
ALTER ROLE billie_migrator PASSWORD '$mp';
ALTER ROLE billie_rails_runtime PASSWORD '$rp';
ALTER ROLE billie_identity_runtime PASSWORD '$ip';
SQL
  if [[ "$(psqls -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='$DB'")" != 1 ]]; then
    psqls -d postgres -c "CREATE DATABASE \"$DB\" OWNER billie_migrator ENCODING 'UTF8' LC_COLLATE 'en_US.UTF-8' LC_CTYPE 'en_US.UTF-8' TEMPLATE template0"
  fi
  psqls -d "$DB" <<SQL
REVOKE ALL ON DATABASE "$DB" FROM PUBLIC;
GRANT CONNECT ON DATABASE "$DB" TO billie_rails_runtime, billie_identity_runtime, billie_migrator;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
ALTER SCHEMA public OWNER TO billie_migrator;
CREATE SCHEMA IF NOT EXISTS identity AUTHORIZATION billie_migrator;
CREATE SCHEMA IF NOT EXISTS billie_release AUTHORIZATION billie_migrator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public, billie_release TO billie_rails_runtime, billie_identity_runtime;
GRANT USAGE ON SCHEMA identity TO billie_identity_runtime;
SQL
  # libpq password file (0600) for the runtime roles; table grants come from ops/cloud-run/runtime-grants.sql after the restore
  local tmp; tmp="$(umask 077; mktemp "$BASE/state/pgpass.XXXXXX")"
  local r p
  for r in billie_rails_runtime:$rp billie_identity_runtime:$ip billie_migrator:$mp; do
    for h in 127.0.0.1 localhost "$RUN"; do echo "$h:$PORT:*:${r%%:*}:${r#*:}" >>"$tmp"; done
  done
  chmod 0600 "$tmp"; mv "$tmp" "$PGPASS"
  [[ $started == 1 ]] && "$PGBIN/pg_ctl" stop -D "$PGDATA" -m fast -w >/dev/null
  say "initialised: port $PORT, database $DB, socket dir $RUN, credentials in $PGPASS (not printed)"
}

cmd_tune() {
  [[ -f "$PGDATA/PG_VERSION" ]] || { echo "no cluster (run init)" >&2; exit 1; }
  write_conf
  if running; then
    "$PGBIN/pg_ctl" reload -D "$PGDATA" >/dev/null
    local pend; pend="$(psqls -d postgres -Atc "SELECT string_agg(name, ', ') FROM pg_settings WHERE pending_restart" 2>/dev/null || true)"
    [[ -n "$pend" ]] && say "reloaded; restart needed for: $pend" || say "reloaded; no restart needed"
  else
    say "rewrote billie.conf (server not running)"
  fi
}

FAILS=0
ok() { echo "  ok    $*"; }
bad() { echo "  FAIL  $*"; FAILS=$((FAILS+1)); }
expect() {  # expect <name> <expected> <actual>
  [[ "$3" == "$2" ]] && ok "$1 = $3" || bad "$1: expected '$2', got '$3'"
}

cmd_check() {
  [[ -f "$PGDATA/PG_VERSION" ]] || { echo "no cluster at $PGDATA" >&2; exit 1; }
  local mode; mode="$(stat -f %Lp "$PGDATA" 2>/dev/null || stat -c %a "$PGDATA")"
  expect "pgdata mode" 700 "$mode"
  grep -qE '^host +all +all +(0\.0\.0\.0|::/0)' "$PGDATA/pg_hba.conf" && bad "pg_hba allows non-local clients" || ok "pg_hba is local-only"
  grep -qE '\b(trust)\b' <(grep -v '^#' "$PGDATA/pg_hba.conf") && bad "pg_hba uses trust" || ok "pg_hba has no trust"
  if ! running; then bad "server not running (live settings not checked)"; echo "check: $FAILS failure(s)"; exit 1; fi
  q() { psqls -d postgres -Atc "$1"; }
  expect "server major" 18 "$(q "SELECT current_setting('server_version_num')::int/10000")"
  expect "data_checksums" on "$(q "SHOW data_checksums")"
  expect "server_encoding" UTF8 "$(q "SHOW server_encoding")"
  expect "listen_addresses" 127.0.0.1 "$(q "SHOW listen_addresses")"
  expect "port" "$PORT" "$(q "SHOW port")"
  expect "unix_socket_directories" "$RUN" "$(q "SHOW unix_socket_directories")"
  expect "password_encryption" scram-sha-256 "$(q "SHOW password_encryption")"
  expect "wal_level" logical "$(q "SHOW wal_level")"
  expect "max_slot_wal_keep_size" 4GB "$(q "SHOW max_slot_wal_keep_size")"
  expect "wal_compression enabled" t "$(q "SELECT current_setting('wal_compression') <> 'off'" | sed 's/true/t/')"
  expect "logging_collector" on "$(q "SHOW logging_collector")"
  expect "fsync" on "$(q "SHOW fsync")"
  local rs; rs="$(q "SELECT current_setting('max_replication_slots')::int >= 4")"; expect "max_replication_slots >= 4" t "$rs"
  local it; it="$(q "SELECT current_setting('idle_in_transaction_session_timeout') <> '0'")"; expect "idle_in_transaction timeout set" t "$it"
  local r
  for r in billie_migrator billie_rails_runtime billie_identity_runtime; do
    expect "role $r (login, not superuser)" "t|f" "$(q "SELECT rolcanlogin||'|'||rolsuper FROM pg_roles WHERE rolname='$r'" | sed 's/true/t/;s/false/f/')"
  done
  expect "database exists" 1 "$(q "SELECT count(*) FROM pg_database WHERE datname='$DB'")"
  local dq; dq() { psqls -d "$DB" -Atc "$1"; }
  expect "extension pgcrypto" 1 "$(dq "SELECT count(*) FROM pg_extension WHERE extname='pgcrypto'")"
  expect "schemas public/identity/billie_release" 3 "$(dq "SELECT count(*) FROM pg_namespace WHERE nspname IN ('public','identity','billie_release')")"
  expect "PUBLIC cannot connect" f "$(q "SELECT has_database_privilege('public', '$DB', 'CONNECT')" | sed 's/false/f/;s/true/t/')"
  [[ -f "$PGPASS" && "$(stat -f %Lp "$PGPASS" 2>/dev/null || stat -c %a "$PGPASS")" == 600 ]] && ok "pgpass mode 600" || bad "pgpass missing or not 0600"
  if [[ $FAILS == 0 ]]; then echo "check: all passed"; else echo "check: $FAILS failure(s)"; exit 1; fi
}

case "${1:-}" in
  init) cmd_init ;;
  tune) cmd_tune ;;
  check) cmd_check ;;
  start) running || "$PGBIN/pg_ctl" start -D "$PGDATA" -w -t 60 -l "$LOGS/pg_ctl.log" >/dev/null ;;
  stop) running && "$PGBIN/pg_ctl" stop -D "$PGDATA" -m fast -w >/dev/null || true ;;
  *) echo "usage: cluster.sh init|tune|check|start|stop" >&2; exit 2 ;;
esac
