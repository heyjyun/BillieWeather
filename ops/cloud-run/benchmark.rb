# Runs inside the disposable network namespace created by benchmark.sh.
require "tempfile"
require "rack/test"
abort "isolated fixture required" unless Rails.env.test? &&
  ENV.fetch("DATABASE_URL") == "postgresql://postgres@127.0.0.1:5432/billie_container_test"
abort "expected an empty fixture" if User.exists?
$stdout.sync = true

def measure(name)
  samples = Array.new(7) do |i|
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    yield i
    (Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000
  end
  warm = samples.drop(1).sort
  puts "BILLIE_BENCH #{name} first_ms=#{samples.first.round(2)} warm_n=#{warm.size} median_ms=#{((warm[2] + warm[3]) / 2).round(2)} max_ms=#{warm.last.round(2)}"
end

def expect_status(session, *allowed)
  raise "Unexpected HTTP #{session.response.status}" unless allowed.include?(session.response.status)
end

password = SecureRandom.hex(24)
Devise.stretches = 11
user = User.create!(email: "presenter@example.invalid", password: password, password_confirmation: password,
  nickname: "Presenter", first_name: "Synthetic", last_name: "Presenter", usage_region: "US", locale: "en", time_zone: "UTC")
user.create_default_team
Finance::Profile.find_or_create_by!(user: user) { |profile| profile.currency = "USD" }
routes = Rails.application.routes.url_helpers
web = ActionDispatch::Integration::Session.new(Rails.application)
measure("postgres_connect_and_select") do
  PG.connect(ENV.fetch("DATABASE_URL")) { |conn| raise unless conn.exec("SELECT 1").getvalue(0, 0) == "1" }
end
measure("client_login_bcrypt11") do
  web.post("/api/client/v1/session", params: {email: user.email, password: password}, as: :json)
  expect_status(web, 201)
  raise "missing session" if web.response.parsed_body["token"].blank?
end
web.post(routes.user_session_path, params: {user: {email: user.email, password: password}})
expect_status(web, 302, 303)
measure("csv_import_100") do |index|
  Tempfile.create(["synthetic", ".csv"]) do |file|
    file.puts "Date,Description,Amount"
    100.times { |row| file.puts "2026-11-02,Synthetic #{index}-#{row},-#{index * 100 + row + 1}.00" }
    file.rewind
    count = user.finance_transactions.count
    upload = Rack::Test::UploadedFile.new(file.path, "text/csv", original_filename: "synthetic-#{index}.csv")
    web.post(routes.finance_statements_path, params: {file: upload})
    expect_status(web, 302, 303)
    raise "import count mismatch" unless user.finance_transactions.count == count + 100
  end
end
measure("dashboard_html_700_rows") do
  web.get(routes.finance_dashboard_path)
  expect_status(web, 200)
  raise "dashboard missing" unless web.response.body.include?("financial-overview")
end
measure("dashboard_data_recent") do
  web.get(routes.finance_dashboard_path(format: :json), params: {section: "recent"})
  expect_status(web, 200)
end
# Drive a real Puma socket with an authenticated synthetic cookie. The observer counts
# client connections across both application processes in this otherwise empty cluster.
puma_origin = "http://127.0.0.1:8080"
login = Net::HTTP.post_form(URI(puma_origin + routes.user_session_path),
  {"user[email]" => user.email, "user[password]" => password})
raise "Puma sign-in failed: HTTP #{login.code}" unless login.is_a?(Net::HTTPRedirection)
cookies = Array(login.get_fields("set-cookie")).map { |item| item.split(";", 2).first }.join("; ")
raise "Puma did not set a session cookie" if cookies.empty?
endpoint = URI("http://127.0.0.1:8080" + routes.finance_dashboard_path(format: :json) + "?section=recent")
latencies = []
peak = 0
PG.connect(ENV.fetch("DATABASE_URL")) do |observer|
  3.times do
    gate = Queue.new
    ready = Queue.new
    workers = Array.new(10) do
      Thread.new do
        ready << true
        gate.pop
        start = Process.clock_gettime(Process::CLOCK_MONOTONIC)
        result = Net::HTTP.get_response(endpoint, {"Cookie" => cookies})
        raise "dashboard burst returned #{result.code}" unless result.code == "200" && result.content_type == "application/json"
        (Process.clock_gettime(Process::CLOCK_MONOTONIC) - start) * 1000
      end
    end
    10.times { ready.pop }
    10.times { gate << true }
    while workers.any?(&:alive?)
      count = observer.exec("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'").getvalue(0, 0).to_i
      peak = [peak, count].max
      sleep 0.02
    end
    latencies.concat(workers.map(&:value))
  end
end
latencies.sort!
puts "BILLIE_BENCH http_dashboard_concurrency=10 n=30 median_ms=#{((latencies[14] + latencies[15]) / 2).round(2)} p95_ms=#{latencies[28].round(2)} peak_pg_clients=#{peak}"
measure("insight_rules") do
  web.post(routes.generate_finance_insights_path, params: {provider: "rules"})
  expect_status(web, 302, 303)
end
# Exercise the real chat controller and parser with a deterministic provider response.
# The fixture supplies its response in memory.
ENV["OPENAI_API_KEY"] = "offline-fixture"
ENV["OPENAI_MODEL"] = "fixture"
response = Net::HTTPOK.new("1.1", "200", "OK")
response.define_singleton_method(:body) do
  JSON.generate(status: "completed", output: [{type: "message", content: [{type: "output_text", text: "Fixture answer"}]}])
end
transport = Net::HTTP.new("localhost")
transport.define_singleton_method(:request) { |*| response }
Net::HTTP.define_singleton_method(:new) { |*| transport }
measure("insight_chat_stubbed_provider") do
  web.post(routes.chat_finance_insights_path, params: {consent: "1", messages: [{role: "user", content: "Summarize my spending"}]}, as: :json)
  expect_status(web, 200)
  raise "wrong model response" unless web.response.parsed_body.fetch("answer") == "Fixture answer"
end
