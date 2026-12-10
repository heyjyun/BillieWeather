require "test_helper"
require "digest"
require_relative "support/synthetic_ledger"
require_relative "support/probe"

# Transactions page benchmark (PWA-080): the CSV download, the list's COUNT + OFFSET pages and the search, on a
# synthetic ledger. Not part of the ordinary suite (the file name does not end in _test.rb); run it on purpose:
#
#   PERF_ROWS=50000 bin/rails test test/performance/transactions_page_benchmark.rb
#   PERF_TRGM=1 ...    also measures the searches with the trigram indexes of the prepared pg_trgm migration
#                      (creates the extension inside the test transaction; the local test database only)
#
# The CSV is fetched by calling the Rack application directly and reading the body chunk by chunk, the way a
# server sends it, so the measured memory is the server's and not the test client's copy of the file.
# `peak_rss_mb` is the growth of the process's resident memory during the download (sampled with ps every 20 ms). `sha256` identifies the file: equal digests mean byte-identical output.
class TransactionsPageBenchmark < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  test "transactions page on a synthetic ledger" do
    travel_to Time.utc(2026, 11, 30, 18)
    rows = Integer(ENV.fetch("PERF_ROWS", "20000"))
    accounts = Integer(ENV.fetch("PERF_ACCOUNTS", "30"))
    user = create(:user)
    BilliePerf::SyntheticLedger.new(user: user, transactions: rows, accounts: accounts).generate!
    live = Finance::Transaction.where(user_id: user.id).live.count
    puts "\n#{rows} generated, #{live} live, commit #{`git rev-parse --short HEAD 2>/dev/null`.strip}"

    sign_in user
    get "/app/transactions" # warm: autoloading, templates

    csv = export(user)
    assert_equal 200, csv[:status]
    assert_equal live + 1, csv[:lines]
    puts format("csv: status %d, %d bytes, %d lines, sha256 %s, queries %d, db %.0f ms, wall %.0f ms, first byte %.0f ms, allocations %d, peak_rss_mb +%.1f",
      csv[:status], csv[:bytes], csv[:lines], csv[:sha256], csv[:queries], csv[:db_ms], csv[:wall_ms], csv[:first_byte_ms], csv[:allocations], csv[:peak_rss_mb])

    pages = {"page 1" => "/app/transactions", "page 100" => "/app/transactions?page=100", "last page" => "/app/transactions?page=100000",
             "search 'merchant 17'" => "/app/transactions?search=merchant+17", "search 'merchant 399'" => "/app/transactions?search=merchant+399",
             "search no match" => "/app/transactions?search=zqxj"}
    report_pages(user, pages, "list")
    if ENV["PERF_TRGM"] == "1"
      connection = ActiveRecord::Base.connection
      connection.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
      %w[description original_description note].each do |column|
        connection.execute("CREATE INDEX index_finance_transactions_on_#{column}_trgm ON finance_transactions USING gin (#{column} gin_trgm_ops)")
      end
      connection.execute("ANALYZE finance_transactions")
      report_pages(user, pages.select { |name, _| name.start_with?("search") }, "trgm")
    end
    explain(user)
  end

  private

  def report_pages(user, pages, label)
    pages.each do |name, path|
      samples = (0..4).map do
        ActiveRecord::Base.connection.clear_query_cache
        BilliePerf::Probe.measure do
          sign_in user
          get path
          [response.status, response.body.bytesize]
        end
      end.drop(1)
      wall = BilliePerf::Probe.percentile(samples.map(&:wall_ms), 50)
      db = BilliePerf::Probe.percentile(samples.map(&:db_ms), 50)
      count_ms = samples.last.statements.select { |_, sql| sql.include?("COUNT(") && sql.include?("finance_transactions") }.sum(&:first)
      list_ms = samples.last.statements.select { |_, sql| sql.match?(/FROM "finance_transactions".*ORDER BY/m) && !sql.include?("COUNT(") }.sum(&:first)
      puts format("%-6s %-24s status %d queries %3d  wall p50 %7.1f ms  db %6.1f ms  count %6.1f ms  list %6.1f ms",
        label, name, samples.last.status, samples.last.queries, wall, db, count_ms, list_ms)
    end
  end

  def export(user)
    ActiveRecord::Base.connection.clear_query_cache
    sign_in user
    env = Rack::MockRequest.env_for("http://www.example.com/app/transactions.csv", "HTTP_ACCEPT" => "text/csv")
    digest = Digest::SHA256.new
    bytes = lines = 0
    first_byte = nil
    GC.start
    rss_before = rss
    peak = rss_before
    sampler = Thread.new { loop { peak = [peak, rss].max; sleep 0.02 } }
    sample = BilliePerf::Probe.measure do
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      status, _headers, body = Rails.application.call(env)
      begin
        body.each do |chunk|
          first_byte ||= (Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000
          digest << chunk
          bytes += chunk.bytesize
          lines += chunk.count("\n")
        end
      ensure
        body.close if body.respond_to?(:close)
      end
      [status, bytes]
    end
    sampler.kill
    peak = [peak, rss].max
    {status: sample.status, bytes: bytes, lines: lines, sha256: digest.hexdigest, queries: sample.queries, db_ms: sample.db_ms,
     wall_ms: sample.wall_ms, first_byte_ms: first_byte.to_f, allocations: sample.allocations, peak_rss_mb: (peak - rss_before) / 1024.0}
  end

  def explain(user)
    connection = ActiveRecord::Base.connection
    base = "FROM finance_transactions WHERE user_id = #{Integer(user.id)} AND deleted_at IS NULL AND superseded_by_id IS NULL AND settled_into_id IS NULL"
    search = "(description ILIKE '%merchant 399%' OR original_description ILIKE '%merchant 399%' OR note ILIKE '%merchant 399%')"
    {"count" => "SELECT COUNT(*) #{base}", "page 100" => "SELECT id #{base} ORDER BY booked_on DESC, id DESC LIMIT 50 OFFSET 4950",
     "search count" => "SELECT COUNT(*) #{base} AND #{search}"}.each do |name, sql|
      plan = connection.select_values("EXPLAIN (ANALYZE, BUFFERS OFF, TIMING OFF, SUMMARY ON) #{sql}")
      puts "-- #{name}: #{plan.first.squish.first(110)} | #{plan.grep(/Execution Time/).first}"
    end
  end

  # Resident set size of this process in kilobytes.
  def rss = Integer(`ps -o rss= -p #{Process.pid}`.strip)
end
