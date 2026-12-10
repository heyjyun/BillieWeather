require "test_helper"
require "json"
require "csv"
require_relative "support/synthetic_ledger"
require_relative "support/probe"
require_relative "support/workload"

# Workload benchmark (exports, receipt files, forecast). Not part of the ordinary suite (the file name does
# not end in _test.rb); run it on purpose, one process per size so the peak memory of one size is not hidden
# by the previous one:
#
#   TEST_ENV_NUMBER=<tag> PERF_TX=100000 PERF_LABEL=after bin/rails test test/performance/workload_benchmark.rb
#   PERF_ONLY=export_csv,export_xlsx,receipts,forecast   chooses the sections (default: all)
#   PERF_RUNS=5                                          repetitions for latency percentiles
#   PERF_DUMP=/some/dir                                  also writes each exported file there
#
# Everything runs inside the test transaction on a deterministic synthetic ledger. Results are appended to
# tmp/perf/workload-<label>.jsonl. Wall time is reported next to round trips, allocated objects and peak
# resident memory because the machine is shared: compare the counts first.
class WorkloadBenchmark < ActionDispatch::IntegrationTest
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
    row = {section: section, label: @label, commit: `git rev-parse --short HEAD 2>/dev/null`.strip, load: BilliePerf::Workload.load_average, at: Time.now.utc.iso8601}.merge(data)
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
      revisit = BilliePerf::Probe.measure do
        get path, headers: (etag ? {"If-None-Match" => etag} : {})
        [response.status, response.body.bytesize]
      end
      steady = samples.last.first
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
    fits = BilliePerf::Workload.count_prophet_fits do
      samples = (1..@runs).map do
        ActiveRecord::Base.connection.clear_query_cache
        BilliePerf::Probe.measure do
          get "/app/forecast"
          [response.status, response.body.bytesize]
        end
      end
      steady = samples.last
      @forecast_row = {transactions: transactions, status: steady.status, queries: steady.queries, writes: steady.writes,
                       wall_p50: BilliePerf::Probe.percentile(samples.map(&:wall_ms), 50).round, allocations: steady.allocations}
    end
    record("forecast_page", @forecast_row.merge(prophet_fits_per_view: fits.fdiv(@runs).round(2), cache_store: Rails.cache.class.name))
  end
end
