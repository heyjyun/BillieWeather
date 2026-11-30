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
trap 'docker rm -fv "$check" "$db" >/dev/null 2>&1 || true' EXIT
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
docker create --name "$check" --network "container:$db" -e DATABASE_URL="$url" -e PGPASSWORD="$pw" \
  "$identity" .venv/bin/python /fixture/ops/cloud-run/check_roles.py >/dev/null
# docker cp preserves the owner-check script's repo-relative paths.
mkdir -p /tmp/billie-grants-$$/fixture/{ops,db}
cp -R ops/cloud-run /tmp/billie-grants-$$/fixture/ops/
cp db/schema.rb /tmp/billie-grants-$$/fixture/db/
docker cp /tmp/billie-grants-$$/fixture "$check:/fixture"
rm -r /tmp/billie-grants-$$
docker start -a "$check"
[[ $(docker inspect --format '{{.State.ExitCode}}' "$check") == 0 ]]
