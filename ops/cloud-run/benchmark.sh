#!/usr/bin/env bash
# Cloud Build worker, immutable application image. Both containers share only loopback.
set -euo pipefail
image=${1:?supply the Rails image at its sha256 digest}
[[ "$image" =~ ^us-east5-docker\.pkg\.dev/billieweather/billie-images/rails@sha256:[[:xdigit:]]{64}$ ]]
suffix="$$-$RANDOM"
db="billie-bench-db-$suffix"
app="billie-bench-app-$suffix"
trap 'docker rm -fv "$app" "$db" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$db" --network none --tmpfs /var/lib/postgresql \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=billie_container_test postgres:18 >/dev/null
for attempt in {1..60}; do
  if docker exec "$db" pg_isready -q -h 127.0.0.1 && docker exec "$db" psql -U postgres -d billie_container_test -Atqc 'SELECT 1' >/dev/null; then break; fi
  sleep 1
done
docker run -d --name "$app" --network "container:$db" --cpus=1 --memory=2g \
  -e RAILS_ENV=test -e SECRET_KEY_BASE_DUMMY=1 -e RAILS_MAX_THREADS=10 \
  -e DATABASE_URL=postgresql://postgres@127.0.0.1:5432/billie_container_test \
  "$image" sleep 1800 >/dev/null
docker cp ops/cloud-run/benchmark.rb "$app:/tmp/benchmark.rb"
docker exec "$app" bundle exec rails db:schema:load
# Measure a fresh Puma process and warm HTTP readiness inside the worker.
docker exec "$app" ruby -rnet/http -e '
  start = Process.clock_gettime(Process::CLOCK_MONOTONIC)
  pid = spawn({"PORT" => "8080"}, "bundle", "exec", "puma", "-C", "config/puma.rb", out: "/tmp/puma.log", err: [:child, :out])
  begin
    uri = URI("http://127.0.0.1:8080/up")
    loop do
      break if (Net::HTTP.get_response(uri).code == "200" rescue false)
      abort "Puma startup failed" if Process.clock_gettime(Process::CLOCK_MONOTONIC) - start > 90
      sleep 0.05
    end
    puts "BILLIE_BENCH puma_first_health_ms=#{((Process.clock_gettime(Process::CLOCK_MONOTONIC) - start)*1000).round(2)}"
    a = 12.times.map do
      t = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      raise unless Net::HTTP.get_response(uri).code == "200"
      (Process.clock_gettime(Process::CLOCK_MONOTONIC) - t) * 1000
    end.sort
    puts "BILLIE_BENCH warm_http_health_n=12 median_ms=#{((a[5]+a[6])/2).round(2)} max_ms=#{a.last.round(2)}"
  ensure
    Process.kill("TERM", pid) rescue nil
    Process.wait(pid)
  end'
docker exec "$app" bundle exec rails runner /tmp/benchmark.rb
