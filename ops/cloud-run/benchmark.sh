#!/usr/bin/env bash
# Both containers exit after one synthetic run. No cloud credentials or Neon URL are injected.
set -euo pipefail
[[ "$RAILS_ENV" == test && "$DATABASE_URL" == postgresql://postgres@127.0.0.1:5432/billie_container_test ]]
trap 'result=$?; echo "$result" > /coord/exit.tmp; mv /coord/exit.tmp /coord/done' EXIT
bundle exec ruby -rpg -e '
  90.times do
    begin
      PG.connect(ENV.fetch("DATABASE_URL")) { |conn| abort unless conn.db == "billie_container_test" }
      exit 0
    rescue PG::ConnectionBad
      sleep 1
    end
  end
  abort "disposable PostgreSQL startup failed"'
bundle exec rails db:schema:load
# Measure a fresh Puma process and warm HTTP readiness inside the worker.
ruby -rnet/http -e '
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
    abort "fixture checks failed" unless system("bundle", "exec", "rails", "runner", "/tmp/benchmark.rb")
  ensure
    Process.kill("TERM", pid) rescue nil
    Process.wait(pid)
  end'
