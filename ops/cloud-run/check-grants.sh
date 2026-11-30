#!/usr/bin/env bash
# Run only on a disposable Docker build worker. Nothing publishes a port.
set -euo pipefail
rails=${1:?Rails image}
identity=${2:?Identity image}
for image in "$rails" "$identity"; do
  [[ "$image" =~ ^us-east5-docker\.pkg\.dev/billieweather/billie-images/(rails|identity)@sha256:[[:xdigit:]]{64}$ ]]
done
db="billie-grants-db-$$"
check="billie-grants-check-$$"
web="billie-grants-web-$$"
ident="billie-grants-identity-$$"
trap 'docker rm -fv "$web" "$ident" "$check" "$db" >/dev/null 2>&1 || true' EXIT
rails_pw=$(head -c 36 /dev/urandom | base64)
identity_pw=$(head -c 36 /dev/urandom | base64)
pw=$(head -c 32 /dev/urandom | base64)
docker run -d --name "$db" --network none --tmpfs /var/lib/postgresql \
  -e POSTGRES_PASSWORD="$pw" -e POSTGRES_DB=billie_container_test postgres:18 >/dev/null
for attempt in {1..45}; do
  if docker exec "$db" pg_isready -q -h 127.0.0.1; then break; fi
  sleep 1
done
url=postgresql://postgres@127.0.0.1/billie_container_test
docker run --rm --network "container:$db" -e DATABASE_URL="$url" -e PGPASSWORD="$pw" \
  -e RAILS_ENV=test -e SECRET_KEY_BASE_DUMMY=1 "$rails" bundle exec rails db:schema:load
docker create --name "$check" -e FIXTURE_RAILS_PASSWORD="$rails_pw" -e FIXTURE_IDENTITY_PASSWORD="$identity_pw" --network "container:$db" -e DATABASE_URL="$url" -e PGPASSWORD="$pw" \
  "$identity" .venv/bin/python /fixture/ops/cloud-run/check_roles.py >/dev/null
# docker cp preserves the owner-check script's repo-relative paths.
mkdir -p /tmp/billie-grants-$$/fixture/{ops,db}
cp -R ops/cloud-run /tmp/billie-grants-$$/fixture/ops/
cp db/schema.rb /tmp/billie-grants-$$/fixture/db/
docker cp /tmp/billie-grants-$$/fixture "$check:/fixture"
rm -r /tmp/billie-grants-$$
docker start -a "$check"
[[ $(docker inspect --format '{{.State.ExitCode}}' "$check") == 0 ]]
pins=(-e BILLIE_DB_ENV=local -e BILLIE_DB_NAME=billie_container_test -e BILLIE_DB_HOST=127.0.0.1 -e BILLIE_DB_TARGET_ID=synthetic_role_fixture)
docker create --name "$web" --network "container:$db" --cpus=1 --memory=2g "${pins[@]}" \
  -e BILLIE_SECRET_KEY_BASE="$(head -c 64 /dev/urandom | base64 | tr -d '\n')" -e PGPASSWORD="$rails_pw" \
  -e DATABASE_URL=postgresql://billie_rails_runtime@127.0.0.1/billie_container_test \
  -e BASE_URL=https://example.invalid -e PORT=8080 "$rails" >/dev/null
docker create --name "$ident" --network "container:$db" "${pins[@]}" \
  -e PGPASSWORD="$identity_pw" -e DATABASE_URL=postgresql://billie_identity_runtime@127.0.0.1/billie_container_test \
  -e IDENTITY_ENV=production -e PUBLIC_URL=https://example.invalid -e TOKEN_HMAC_KEY="$identity_pw" \
  -e MAIL_DELIVERY=postmark -e POSTMARK_API_TOKEN=offline-fixture -e MAIL_FROM=synthetic@example.invalid \
  -e CORS_ALLOWED_ORIGINS=tauri://localhost -e EMAIL_VERIFICATION_REQUIRED=true -e PORT=8100 "$identity" >/dev/null
start=$(date +%s)
docker start "$web" "$ident" >/dev/null
for attempt in {1..90}; do
  if docker exec "$ident" .venv/bin/python -c 'import urllib.request as u; u.urlopen("http://127.0.0.1:8080/up", timeout=2); u.urlopen("http://127.0.0.1:8100/health", timeout=2)' 2>/dev/null; then break; fi
  sleep 1
done
docker exec "$ident" .venv/bin/python -c '
import json
from urllib.error import HTTPError
from urllib.request import urlopen,Request
assert urlopen("http://127.0.0.1:8080/up").status==200
try: urlopen("http://127.0.0.1:8080/api/client/v1/account")
except HTTPError as e: assert e.code==401
else: raise SystemExit("Private account endpoint accepted an anonymous caller")
assert json.load(urlopen("http://127.0.0.1:8100/health"))["status"]=="ok"
result=urlopen(Request("http://127.0.0.1:8100/v1/config",headers={"Origin":"tauri://localhost"}))
assert result.headers["Access-Control-Allow-Origin"]=="tauri://localhost"
config=json.load(result)
assert config["registration_open"] and config["mail_delivery"]=="postmark"
assert "required" in config.values()
'
echo "BILLIE_CHECK production-mode startup, both health probes, anonymous account rejection and Identity CORS passed; elapsed_s=$(( $(date +%s) - start ))"
