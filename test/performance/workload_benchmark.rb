require "test_helper"
require "json"
require "csv"
require "support/billie_method_stub"
require_relative "support/synthetic_ledger"
require_relative "support/probe"
require_relative "support/workload"

# Workload benchmark (exports, receipt files, forecast). Not part of the ordinary suite (the file name does
# not end in _test.rb); run it on purpose, one process per size so the peak memory of one size is not hidden
# by the previous one:
#
#   TEST_ENV_NUMBER=<tag> PERF_TX=100000 PERF_LABEL=after bin/rails test test/performance/workload_benchmark.rb
#   PERF_ONLY=export_csv,export_xlsx,receipts,forecast,snapshots,budget   chooses sections (default: all)
#   PERF_RUNS=5                                          repetitions per receipt size for latency percentiles
#   PERF_DUMP=/some/dir                                  also writes each exported file there
#
# Everything runs inside the test transaction on a deterministic synthetic ledger. Results are appended to
# tmp/perf/workload-<label>.jsonl. Wall time is reported next to round trips, allocated objects and peak
# resident memory because the machine is shared: compare the counts first.
class WorkloadBenchmark < ActionDispatch::IntegrationTest
  include BillieMethodStub
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  setup do
    @label = ENV.fetch("PERF_LABEL", "run")
    @runs = Integer(ENV.fetch("PERF_RUNS", "3"))
    @only = ENV["PERF_ONLY"].to_s.split(",").presence
    @user = create(:user)
  end

  def wanted?(name) = @only.nil? || @only.include?(name)

  def record(section, data)
    commit = ENV["PERF_COMMIT"].presence || `git rev-parse --short HEAD 2>/dev/null`.strip.presence
    row = {section: section, label: @label, commit: commit, load: BilliePerf::Workload.load_average,
      at: Time.at(Process.clock_gettime(Process::CLOCK_REALTIME)).utc.iso8601}.merge(data)
    directory = Rails.root.join("tmp/perf")
    FileUtils.mkdir_p(directory)
    File.open(directory.join("workload-#{@label}.jsonl"), "a") { |file| file.puts(JSON.generate(row)) }
    puts "WORKLOAD #{JSON.generate(row)}"
  end

  test "report export on a synthetic ledger" do
    skip "not selected" unless wanted?("export_csv") || wanted?("export_xlsx")
    travel_to Time.utc(2026, 11, 30, 18) # stable ledger dates and workbook metadata for byte comparisons
    transactions = Integer(ENV.fetch("PERF_TX", "1000"))
    accounts = Integer(ENV.fetch("PERF_ACCOUNTS", [10, transactions / 1000].max.clamp(10, 300).to_s))
    BilliePerf::SyntheticLedger.new(user: @user, transactions: transactions, accounts: accounts).generate!
    sign_in @user
    get finance_report_path # autoloading and template compilation are not part of an export
    %w[csv xlsx].each do |format|
      next unless wanted?("export_#{format}")
      params = {preset: "all_time", export_format: format}
      params[:sheets] = ["transactions"] if format == "xlsx"
      sample = nil
      memory = BilliePerf::Workload.peak_memory do
        sample = BilliePerf::Probe.measure do
          get download_finance_report_path, params: params
          [response.status, response.body.bytesize]
        end
      end
      assert_equal 200, sample.status
      record("export_#{format}", transactions: transactions, accounts: accounts, queries: sample.queries, db_ms: sample.db_ms.round, wall_ms: sample.wall_ms.round,
        allocations: sample.allocations, bytes: sample.bytes, rss_before_mb: memory[:before_mb], rss_peak_mb: memory[:peak_mb], rss_growth_mb: memory[:growth_mb],
        sha256: (format == "csv") ? Digest::SHA256.hexdigest(response.body) : BilliePerf::Workload.xlsx_cells_digest(response.body))
      # PERF_DUMP=<directory> keeps the downloaded file, to compare every part of two runs byte for byte.
      File.binwrite(File.join(ENV["PERF_DUMP"], "export-#{@label}-#{transactions}.#{format}"), response.body) if ENV["PERF_DUMP"].present?
    end
  end

  test "receipt files" do
    skip "not selected" unless wanted?("receipts")
    sign_in @user
    sizes = ENV.fetch("PERF_BLOB_KB", "200,2000,10000").split(",").map { |kb| Integer(kb) * 1024 }
    sizes.each do |size|
      receipt = BilliePerf::Workload.receipt_with_file(@user, bytes: size)
      path = file_finance_receipt_path(receipt)
      get path
      etag = response.headers["ETag"]
      samples = (1..@runs).map do
        ActiveRecord::Base.connection.clear_query_cache
        memory = nil
        sample = nil
        memory = BilliePerf::Workload.peak_memory do
          sample = BilliePerf::Probe.measure do
            get path
            [response.status, response.body.bytesize]
          end
        end
        [sample, memory]
      end
      ActiveRecord::Base.connection.clear_query_cache
      revisit = BilliePerf::Probe.measure do
        get path, headers: (etag ? {"If-None-Match" => etag} : {})
        [response.status, response.body.bytesize]
      end
      steady = samples.last.first
      assert_equal [200, size], [steady.status, steady.bytes]
      record("receipt_file", blob_bytes: size, status: steady.status, queries: steady.queries, allocations: steady.allocations,
        wall_p50: BilliePerf::Probe.percentile(samples.map { |sample, _| sample.wall_ms }, 50).round(1),
        malloc_mb: samples.map { |_, memory| memory[:malloc_mb] }.max, rss_growth_mb: samples.map { |_, memory| memory[:growth_mb] }.max,
        blob_bytes_read: BilliePerf::Workload.blob_bytes_read(steady.statements, size),
        revisit_status: revisit.status, revisit_queries: revisit.queries, revisit_bytes: revisit.bytes,
        revisit_blob_reads: revisit.statements.count { |_, sql| sql.include?("private_storage_files") })
    end
  end

  test "forecast page" do
    skip "not selected" unless wanted?("forecast")
    transactions = Integer(ENV.fetch("PERF_TX", "1000"))
    BilliePerf::SyntheticLedger.new(user: @user, transactions: transactions, accounts: 10).generate!
    sign_in @user
    get "/app/forecast?engine=linear"
    cache = ActiveSupport::Cache::MemoryStore.new
    stub_method(Rails, :cache, cache) do
      income = Finance::Transaction.where(user: @user, kind: "income").order(booked_on: :desc).first!
      %w[cold unchanged income_only].each do |state|
        income.update!(amount: income.amount + 1) if state == "income_only"
        sample = nil
        ActiveRecord::Base.connection.clear_query_cache
        fits = BilliePerf::Workload.count_prophet_fits do
          sample = BilliePerf::Probe.measure do
            get "/app/forecast"
            [response.status, response.body.bytesize]
          end
        end
        assert_equal 200, sample.status
        record("forecast_page", state: state, transactions: transactions, queries: sample.queries,
          writes: sample.writes, wall_ms: sample.wall_ms.round, allocations: sample.allocations,
          prophet_fits: fits, cache_store: cache.class.name)
      end
    end
  end

  test "distinct forecast shapes captured on the same day" do
    skip "not selected" unless wanted?("snapshots")
    forecast = {days: 30, method: :linear, requested_engine: :linear, currency: "USD", income_adjustment: 0, expense_adjustment: 0}
    sample = BilliePerf::Probe.measure do
      60.times { |i| Finance::ForecastSnapshotter.capture!(user: @user, forecast: forecast.merge(income_adjustment: i)) }
      [200, 0]
    end
    record("snapshots", shapes: 60, retained: Finance::ForecastSnapshot.for_user(@user).count,
      queries: sample.queries, writes: sample.writes, wall_ms: sample.wall_ms.round)
  end

  test "budget maintenance over a synthetic ledger and three active monthly budgets" do
    skip "not selected" unless wanted?("budget")
    travel_to Time.utc(2026, 11, 30, 18)
    transactions = Integer(ENV.fetch("PERF_TX", "1000"))
    BilliePerf::SyntheticLedger.new(user: @user, transactions: transactions, accounts: 10).generate!
    actions = Finance::BudgetActions.new(@user)
    %w[Travel Shopping Groceries].each do |category|
      budget = actions.create(scope: "category:#{category}", amount: "200", period: "month").budget
      budget.update_columns(created_at: Time.utc(2026, 8, 15))
    end
    %w[first repeat].each do |run|
      totals = nil
      sample = BilliePerf::Probe.measure do
        totals = Finance::BudgetMaintenanceJob.perform_now(@user.id)
        [200, 0]
      end
      assert_equal 0, totals.fetch(:failures)
      record("budget", run: run, transactions: transactions, budgets: 3, totals: totals,
        queries: sample.queries, writes: sample.writes, wall_ms: sample.wall_ms.round)
    end
  end
end
