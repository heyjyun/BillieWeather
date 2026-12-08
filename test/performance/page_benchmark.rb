require "test_helper"
require "json"
require_relative "support/synthetic_ledger"
require_relative "support/probe"

# Page benchmark on a synthetic ledger. Not part of the ordinary suite (the file name does not end in
# _test.rb); run it on purpose:
#
#   PERF_LEVEL=L2 bin/rails test test/performance/page_benchmark.rb
#   PERF_LEVEL=L3 PERF_RUNS=7 PERF_LABEL=after PERF_PAGES=accounts,transactions bin/rails test test/performance/page_benchmark.rb
#   PERF_SHAPES=accounts ...   prints that page's statements grouped by shape (N+1 hunting)
#   PERF_RTT_MS=22 ...         adds the measured Production round trip (Cloud Run -> Neon) per statement as an estimate
#
# The local database answers in well under a millisecond, so wall time here is CPU plus query execution;
# `est_ms` = wall + round trips x PERF_RTT_MS is the estimate for a database that is a network hop away.
# Results are written to tmp/perf/<label>-<level>.json. Everything runs inside the test transaction.
class PageBenchmark < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  PAGES = {
    "accounts" => "/app/accounts", "transactions" => "/app/transactions", "overview" => "/app",
    "overview_position" => "/app.json?section=position", "overview_flow" => "/app.json?section=flow",
    "overview_spending" => "/app.json?section=spending", "overview_recent" => "/app.json?section=recent",
    "overview_bills" => "/app.json?section=bills", "overview_budget" => "/app.json?section=budget",
    "overview_insight" => "/app.json?section=insight", "overview_forecast" => "/app.json?section=forecast",
    "categories" => "/app/categories", "budgets" => "/app/budgets", "recurring" => "/app/recurring", "reports" => "/app/reports",
    "forecast" => "/app/forecast", "statements" => "/app/statements", "receipts" => "/app/receipts", "data" => "/app/data",
    "reconciliation" => "/app/reconciliation", "insights" => "/app/insights", "tax" => "/app/tax", "fx" => "/app/fx",
    "next_steps" => "/app/next_steps", "receivables" => "/app/receivables", "settings" => "/app/settings",
    "account_edit" => :account_edit, "transactions_search" => "/app/transactions?q=merchant+17", "transactions_account" => :transactions_account
  }.freeze

  test "pages on a synthetic ledger" do
    level = ENV.fetch("PERF_LEVEL", "L1")
    runs = Integer(ENV.fetch("PERF_RUNS", "5"))
    rtt = Float(ENV.fetch("PERF_RTT_MS", "22"))
    label = ENV.fetch("PERF_LABEL", "run")
    wanted = ENV["PERF_PAGES"].to_s.split(",").presence || PAGES.keys
    transactions, accounts = BilliePerf::SyntheticLedger.level(level)

    user = create(:user)
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    BilliePerf::SyntheticLedger.new(user: user, transactions: transactions, accounts: accounts).generate!
    generation = Process.clock_gettime(Process::CLOCK_MONOTONIC) - started
    sign_in user
    first_account = Finance::BankAccount.where(user_id: user.id).order(:sort_order).first

    results = {}
    wanted.each do |name|
      path = PAGES.fetch(name)
      path = "/app/accounts/#{first_account.id}/edit" if path == :account_edit
      path = "/app/transactions?account_id=#{first_account.id}" if path == :transactions_account
      samples = (0..runs).map do
        # Production starts every request with an empty query cache; the test's pinned connection keeps it.
        ActiveRecord::Base.connection_pool.clear_query_cache
        ActiveRecord::Base.connection.clear_query_cache
        BilliePerf::Probe.measure do
          get path
          [response.status, response.body.bytesize]
        end
      end
      warm = samples.drop(1) # the first request also pays autoloading and template compilation
      walls = warm.map(&:wall_ms)
      steady = warm.last
      results[name] = {path: path.sub(first_account.id.to_s, ":id"), status: steady.status, queries: steady.queries, writes: steady.writes, locks: steady.locks,
                       db_ms: BilliePerf::Probe.percentile(warm.map(&:db_ms), 50).round(1),
                       wall_p50: BilliePerf::Probe.percentile(walls, 50).round(1), wall_p95: BilliePerf::Probe.percentile(walls, 95).round(1),
                       est_p50: (BilliePerf::Probe.percentile(walls, 50) + steady.queries * rtt).round, est_p95: (BilliePerf::Probe.percentile(walls, 95) + steady.queries * rtt).round,
                       allocations: steady.allocations, bytes: steady.bytes, first_wall: samples.first.wall_ms.round(1), first_queries: samples.first.queries}
      next unless ENV["PERF_SHAPES"].to_s.split(",").include?(name)
      puts "\n== #{name}: #{steady.queries} statements by shape (count, ms, sql)"
      BilliePerf::Probe.shapes(steady.statements).each { |count, ms, shape| puts format("%3d %8.1f  %s", count, ms, shape) }
    end

    report = {label: label, level: level, transactions: transactions, accounts: accounts, runs: runs, rtt_ms: rtt, generated_in_s: generation.round(1),
              commit: `git rev-parse --short HEAD 2>/dev/null`.strip, ruby: RUBY_VERSION, pages: results}
    directory = Rails.root.join("tmp/perf")
    FileUtils.mkdir_p(directory)
    File.write(directory.join("#{label}-#{level}.json"), JSON.pretty_generate(report))

    puts "\n#{label} #{level}: #{transactions} entries, #{accounts} accounts (generated in #{generation.round(1)} s), #{runs} warm runs, RTT estimate #{rtt} ms"
    puts format("%-22s %6s %7s %6s %8s %9s %9s %8s %8s %10s %9s", "page", "status", "queries", "writes", "db_ms", "wall_p50", "wall_p95", "est_p50", "est_p95", "alloc", "bytes")
    results.each do |name, r|
      puts format("%-22s %6s %7d %6d %8.1f %9.1f %9.1f %8d %8d %10d %9d", name, r[:status], r[:queries], r[:writes], r[:db_ms], r[:wall_p50], r[:wall_p95], r[:est_p50], r[:est_p95], r[:allocations], r[:bytes])
    end
    total = results.values
    puts format("%-22s %6s %7d %6d %8.1f %9.1f", "TOTAL", "", total.sum { |r| r[:queries] }, total.sum { |r| r[:writes] }, total.sum { |r| r[:db_ms] }, total.sum { |r| r[:wall_p50] })
    assert results.values.all? { |r| r[:status].to_i < 500 }, "a page failed: #{results.select { |_, r| r[:status].to_i >= 500 }.keys.join(", ")}"
  end
end
