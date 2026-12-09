#!/usr/bin/env bash
# Exercises devdb.sh on a scratch cluster (free port, temp HOME). Cleans up its own processes and data.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"; D="$HERE/devdb.sh"
TMP="$(mktemp -d /tmp/ddb.XXXXXX)"
PORT="$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')"
export BILLIE_DEVDB_HOME="$TMP/h" BILLIE_DEVDB_PORT="$PORT"
pass=0; failn=0
cleanup() { "$D" stop >/dev/null 2>&1; rm -rf "$TMP"; }
trap cleanup EXIT
ok() { if [[ "$1" == 0 ]]; then pass=$((pass+1)); echo "ok   $2"; else failn=$((failn+1)); echo "FAIL $2"; fi; }
t() { local name="$1"; shift; "$@" >"$TMP/out" 2>&1; ok $? "$name"; }
refuses() { local name="$1"; shift; if "$@" >"$TMP/out" 2>&1; then ok 1 "$name (should refuse)"; else grep -q "devdb:" "$TMP/out" && ! grep -q "not running" "$TMP/out"; ok $? "$name"; fi; }
PSQL() { PGPASSFILE="$BILLIE_DEVDB_HOME/pgpass" /opt/homebrew/opt/postgresql@18/bin/psql -X -Atq -h "$BILLIE_DEVDB_HOME/run" -p "$PORT" -U "$(id -un)" "$@"; }

t "init" "$D" init
t "init idempotent" "$D" init
t "start" "$D" start
t "status" "$D" status
[[ "$(stat -f %Lp "$BILLIE_DEVDB_HOME/password")" == 600 && "$(stat -f %Lp "$BILLIE_DEVDB_HOME/pgpass")" == 600 ]]; ok $? "secret files mode 600"
grep -q "listen_addresses = '127.0.0.1'" "$BILLIE_DEVDB_HOME/data/postgresql.conf"; ok $? "loopback only"
t "create" "$D" create scratch_a_development
refuses "create duplicate" "$D" create scratch_a_development
refuses "invalid name" "$D" create 'Bad;Name'
PSQL -d scratch_a_development -c "CREATE TABLE t(i int); INSERT INTO t SELECT generate_series(1,100)"
t "clone (template)" "$D" clone scratch_a_development scratch_b_development
[[ "$(PSQL -d scratch_b_development -c 'SELECT count(*) FROM t')" == 100 ]]; ok $? "clone has data"
# clone with an open connection on the source -> pg_dump fallback
( PSQL -d scratch_a_development -c 'SELECT pg_sleep(6)' >/dev/null 2>&1 & ); sleep 1
t "clone (dump fallback)" "$D" clone scratch_a_development scratch_c_development
[[ "$(PSQL -d scratch_c_development -c 'SELECT count(*) FROM t')" == 100 ]]; ok $? "fallback clone has data"
t "reset" "$D" reset scratch_b_development
[[ "$(PSQL -d scratch_b_development -c "SELECT count(*) FROM pg_tables WHERE tablename='t'")" == 0 ]]; ok $? "reset empties"
t "list" "$D" list; grep -q scratch_b_development "$TMP/out"; ok $? "list shows database"
"$D" url scratch_a_development >"$TMP/out"; grep -q '@/scratch_a_development?host=' "$TMP/out" && ! grep -q ':[A-Za-z0-9]\{30,\}@' "$TMP/out"; ok $? "url has no password"
"$D" url scratch_a_development --password >"$TMP/out"; grep -q "127.0.0.1:$PORT/scratch_a_development" "$TMP/out"; ok $? "url --password from file"
# the printed URL really connects
PGPASSFILE="$BILLIE_DEVDB_HOME/pgpass" /opt/homebrew/opt/postgresql@18/bin/psql -Atqc 'select 1' "$("$D" url scratch_a_development)" | grep -q 1; ok $? "socket url connects via pgpass"
t "drop" "$D" drop scratch_c_development
refuses "drop production-like name" "$D" drop billie_production
refuses "drop system db" "$D" drop postgres
refuses "clone to production-like name" "$D" clone scratch_a_development prod_copy
t "create-agent" "$D" create-agent claude190ddcd1 --ttl-hours 1 --test
[[ "$(PSQL -d billie_agent_claude190ddcd1_development -c "SELECT count(*) FROM pg_namespace WHERE nspname='identity'")" == 1 ]]; ok $? "agent identity schema"
t "gc keeps unexpired" "$D" gc
PSQL -d postgres -c "SELECT 1 FROM pg_database WHERE datname='billie_agent_claude190ddcd1_development'" | grep -q 1; ok $? "unexpired agent DB kept"
"$D" create-agent oldagent1 --ttl-hours 1 >/dev/null
PSQL -d postgres -c "COMMENT ON DATABASE billie_agent_oldagent1_development IS 'billie-devdb {\"kind\":\"agent\",\"label\":\"oldagent1\",\"created\":1,\"expires\":2}'"
t "gc" "$D" gc
[[ -z "$(PSQL -d postgres -c "SELECT 1 FROM pg_database WHERE datname='billie_agent_oldagent1_development'")" ]]; ok $? "gc drops expired agent DB"
[[ -n "$(PSQL -d postgres -c "SELECT 1 FROM pg_database WHERE datname='scratch_a_development'")" ]]; ok $? "gc leaves non-agent DB"
# guards
PGHOST=db.example.com refuses "guard: remote PGHOST" "$D" list
PGHOST=ep-raspy-sound-bdlg3br7.us-east-2.aws.neon.tech refuses "guard: neon production PGHOST" "$D" list
PGPORT=5433 refuses "guard: PGPORT=5433" "$D" list
PGSERVICE=prod refuses "guard: PGSERVICE" "$D" list
BILLIE_DEVDB_PORT=5433 refuses "guard: production port" "$D" status
BILLIE_DEVDB_HOME=/Library/BillieWeather/production/pg refuses "guard: production home" "$D" status
refuses "import-neon-dev existing target needs --replace" "$D" import-neon-dev scratch_a_development
t "launchagent print" "$D" launchagent print; grep -q "com.billieweather.devdb" "$TMP/out" && ! grep -q '@LABEL@' "$TMP/out"; ok $? "plist rendered"
t "stop" "$D" stop
"$D" status >/dev/null 2>&1; [[ $? -eq 3 ]]; ok $? "status stopped"
echo "passed=$pass failed=$failn"
[[ $failn == 0 ]]
