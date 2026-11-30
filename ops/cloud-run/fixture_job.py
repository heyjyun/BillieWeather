"""Emit the Cloud Run v2 Job for a single disposable synthetic measurement."""
import json
import re
import sys
from pathlib import Path

if len(sys.argv) != 2 or not re.fullmatch(r"sha256:[a-f0-9]{64}", sys.argv[1]):
    sys.exit("Supply the digest of the candidate Rails image.")


def variables(**pairs):
    return [{"name": key, "value": value} for key, value in pairs.items()]


# Only the database sidecar listens on loopback. Both containers exit after the measurement.
database = {
    "name": "fixture-db", "image": "mirror.gcr.io/library/postgres:18",
    "command": ["bash", "-ec"],
    "args": ["""chmod 0777 /coord
docker-entrypoint.sh postgres -c listen_addresses=127.0.0.1 &
pid=$!
trap 'kill -TERM "$pid" 2>/dev/null || true' TERM INT EXIT
while [ ! -e /coord/done ]; do kill -0 "$pid" || exit 1; sleep 1; done
kill -TERM "$pid"
wait "$pid"
test "$(cat /coord/done)" = 0
"""],
    "env": variables(POSTGRES_HOST_AUTH_METHOD="trust", POSTGRES_DB="billie_container_test", PGDATA="/tmp/billie-pg"),
    "resources": {"limits": {"cpu": "1", "memory": "512Mi"}},
}
directory = Path(__file__).resolve().parent
runner = (directory / "benchmark.sh").read_text()
fixture = (directory / "benchmark.rb").read_text()
app = {
    "name": "rails", "image": f"us-east5-docker.pkg.dev/billieweather/billie-images/rails@{sys.argv[1]}",
    "command": ["bash", "-ec"], "args": ["cat > /tmp/benchmark.rb <<'RUBY_FIXTURE'\n" + fixture + "\nRUBY_FIXTURE\n" + runner],
    "env": variables(RAILS_ENV="test", SECRET_KEY_BASE_DUMMY="1", RAILS_MAX_THREADS="10",
                     DATABASE_URL="postgresql://postgres@127.0.0.1:5432/billie_container_test"),
    "resources": {"limits": {"cpu": "1", "memory": "2Gi"}},
}
for container in (app, database):
    container["volumeMounts"] = [{"name": "coord", "mountPath": "/coord"}]
task = {"maxRetries": 0, "timeout": "300s", "serviceAccount": "billie-fixture@billieweather.iam.gserviceaccount.com",
        "containers": [app, database], "volumes": [{"name": "coord", "emptyDir": {"medium": "MEMORY", "sizeLimit": "1Mi"}}]}
print(json.dumps({"labels": {"purpose": "synthetic-benchmark"}, "template": {"taskCount": 1, "parallelism": 1, "template": task}}, indent=2))
