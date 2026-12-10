require "test_helper"
require "csv"
require "zip"
require_relative "../../support/xlsx_reader"

# The previous whole-history implementation, kept as the reference the batched export must match byte for byte.
module ReportStreamingReference
  # Finance::Report#each_transaction_row as it was: every record of the period, loaded at once.
  def reference_rows(report)
    scope = Finance::Transaction.live.where(user_id: report.user.id).includes(:merchant, :bank_account, statement: :bank_account).order(booked_on: :desc, id: :desc)
    scope = scope.where("booked_on >= ?", report.period.start_date) if report.period.start_date
    scope = scope.where("booked_on <= ?", report.period.end_date) if report.period.end_date
    scope.map { |transaction| Finance::Report.row_for(transaction, user: report.user) }
  end

  # Finance::TransactionCsv.generate as it was.
  def reference_csv(rows)
    body = CSV.generate(encoding: "UTF-8") do |csv|
      csv << Finance::TransactionCsv::HEADERS
      rows.each do |row|
        csv << [row.booked_on.iso8601, Finance::TransactionCsv.safe_text(row.account), Finance::TransactionCsv.safe_text(row.merchant), Finance::TransactionCsv.safe_text(row.description),
          Finance::TransactionCsv.safe_text(row.category), row.amount.to_d.to_s("F"), row.currency, row.tax_review, row.excluded, row.counted]
      end
    end
    Finance::TransactionCsv::BOM + body
  end
end

# The report export reads the ledger in batches and writes its files as it goes. These tests keep the
# previous whole-history implementation as the reference and require the same bytes from the new one.
class Finance::ReportStreamingTest < ActiveSupport::TestCase
  include ReportStreamingReference

  # Finance::ExcelReport with the Transactions sheet as it was: one Axlsx row per transaction, all in memory.
  class ReferenceExcelReport < Finance::ExcelReport
    private

    def add_transactions(workbook)
      workbook.add_worksheet(name: sheet_name(:transactions)) do |sheet|
        header(sheet, %w[date account merchant description category amount currency tax_review excluded counted])
        count = 0
        report.each_transaction_row do |item|
          count += 1
          row(sheet, [date(item.booked_on), text(item.account), text(item.merchant), text(item.description), text(category_label(item.category)),
            money(item.amount, currency: item.currency), text(item.currency), text(yes_no(item.tax_review)), text(yes_no(item.excluded)), text(yes_no(item.counted))])
        end
        if count.zero?
          row(sheet, [text(t("no_transactions"), :note)])
        else
          sheet.auto_filter = "A1:J#{count + 1}"
        end
        sheet.column_widths 12, 34, 22, 48, 18, 14, 10, 11, 10, 16
        sheet.sheet_view.pane { |pane|
          pane.top_left_cell = "A2"
          pane.state = :frozen
          pane.y_split = 1
        }
      end
    end
  end

  # Records the Axlsx rows the package's sheets hold and the live Axlsx cells when it is serialized (only while a
  # test listens).
  module PackageRowCounter
    class << self
      attr_accessor :recorder
    end

    def to_stream(*arguments, **options)
      if PackageRowCounter.recorder
        GC.start
        PackageRowCounter.recorder.push([workbook.worksheets.sum { |sheet| sheet.rows.size }, ObjectSpace.each_object(Axlsx::Cell).count])
      end
      super
    end
  end

  setup do
    @user = create(:user)
    @other = create(:user)
    # (An entry cannot point at another person's account or statement: composite foreign keys forbid it.)
    @profile = Finance::Profile.create!(user: @user, currency: "USD")
    @checking = Finance::BankAccount.create!(user: @user, identity_key: "a" * 64, bank_name: "Chase", name: "Checking", last4: "1111", kind: "cash", currency: "USD")
    @euro = Finance::BankAccount.create!(user: @user, name: "Euro wallet", custom_name: "Reise · Kasse", manual: true, currency: "EUR", account_type: "cash")
    @yen = Finance::BankAccount.create!(user: @user, name: "Yen", manual: true, currency: "JPY", account_type: "cash")
    @with_account = Finance::Statement.create!(user: @user, bank_account: @checking, filename: "jan.csv", currency: "USD", sha256: "1" * 64, transaction_count: 1)
    @without_account = Finance::Statement.create!(user: @user, filename: "=orphan.csv", currency: "USD", sha256: "2" * 64, transaction_count: 1)
    @without_account.update_columns(currency: "") # older statements carry no currency
    @merchant = Finance::Merchant.create!(user: @user, name: "Café Zoë & Sons <Ltd>")
    @today = Date.new(2026, 11, 30)
  end

  def add(days_ago, description, amount, **attributes)
    origin = attributes[:statement] ? "import" : "manual"
    Finance::Transaction.create!({user: @user, booked_on: @today - days_ago, description: description, amount: amount, category: "Shopping", entry_origin: origin}.merge(attributes))
  end

  # Every shape row_for distinguishes: account from the entry or from its statement, no account, a merchant
  # record or a name derived from the description, currencies from each source, flags, kinds, text that
  # spreadsheets and XML treat specially.
  def varied_ledger(copies: 1)
    copies.times do |copy|
      add(copy, "Whole Foods Market ##{copy}", "-120.50", statement: @with_account, category: "Food & dining")
      add(copy, "=HYPERLINK(\"http://x\")", "-1.00", bank_account: @checking, merchant: @merchant, tax_review: true)
      add(copy + 1, "咖啡店 Tokyo \u0001 ctrl", "-1200", bank_account: @yen, category: "Food & dining")
      add(copy + 1, "Hotel <Berlin> & \"Spa\"", "-88.10", bank_account: @euro, excluded: true)
      add(copy + 2, "Payroll ACME", "3000.00", statement: @with_account, kind: "income", category: "Income")
      add(copy + 2, "Transfer to savings", "-500.00", statement: @without_account, kind: "transfer", category: "Transfers")
      add(copy + 3, "  +leading plus", "-3.33", statement: @without_account)
      add(copy + 3, "x", "-0.01", category: "Uncategorized")
      add(copy + 4, "Cancelled hold", "-45.00", bank_account: @checking, bank_posting_status: "cancelled")
      add(copy + 4, "Line one\nline two, \"quoted\"", "12.00", bank_account: @checking, kind: "refund")
    end
    trashed = add(1, "Trashed", "-5.00", bank_account: @checking)
    trashed.update_columns(deleted_at: Time.current)
    Finance::Transaction.create!(user: @other, booked_on: @today, description: "Someone else's", amount: "-9.00", category: "Shopping", entry_origin: "manual")
  end

  def report(period: Finance::DashboardPeriod.new(preset: "all_time"))
    Finance::Report.new(user: @user, profile: @profile, period: period, balance_summary: Finance::BalanceSync.summary(user: @user))
  end

  def statements
    sql = []
    capture = ->(_name, _start, _finish, _id, payload) { sql << payload[:sql] unless payload[:cached] || %w[SCHEMA TRANSACTION].include?(payload[:name]) }
    result = ActiveSupport::Notifications.subscribed(capture, "sql.active_record") { yield }
    [result, sql]
  end

  def parts(binary)
    files = {}
    Zip::InputStream.open(StringIO.new(binary)) do |zip|
      while (entry = zip.get_next_entry)
        files[entry.name] = zip.read
      end
    end
    assert_operator files.size, :>=, 8, "a workbook has at least its fixed parts"
    files
  end

  test "batched rows equal the whole-history reference for every row shape and batch size" do
    varied_ledger(copies: 3)
    expected = reference_rows(report)
    assert_equal 30, expected.size
    [1, 7, 30, 31, 2_000].each do |batch_size|
      assert_equal expected.map(&:to_h), report.each_transaction_row(batch_size: batch_size).map(&:to_h), "batch size #{batch_size}"
    end
    period = Finance::DashboardPeriod.new(preset: "custom", start_date: (@today - 3).iso8601, end_date: (@today - 1).iso8601, today: @today)
    bounded = report(period: period)
    assert_operator reference_rows(bounded).size, :<, expected.size
    assert_equal reference_rows(bounded).map(&:to_h), bounded.each_transaction_row(batch_size: 4).map(&:to_h)
  end

  test "the ledger is read one batch per round trip, and lookups once per export" do
    varied_ledger(copies: 10)
    total = Finance::Transaction.live.where(user_id: @user.id).count
    assert_equal 100, total
    export = report # (building the report reads balances; only the export's own reads are counted)
    rows, sql = statements { export.each_transaction_row(batch_size: 25).to_a }
    assert_equal total, rows.size
    ledger = sql.grep(/FROM "finance_transactions"/)
    assert_equal 5, ledger.size, "four full batches and the empty one that ends the export"
    assert ledger.all? { |statement| statement.include?("LIMIT") }
    assert_operator sql.grep(/FROM "finance_bank_accounts"/).size, :<=, 2
    assert_equal 1, sql.grep(/FROM "finance_statements"/).size
    assert_equal 1, sql.grep(/FROM "finance_merchants"/).size
    assert_operator sql.size, :<=, 10

    # One batch per row: an account, statement or merchant is still read once, when a batch first mentions it
    # (3 accounts, 2 statements, 1 merchant here), never once per row or per batch.
    _, more = statements { export.each_transaction_row(batch_size: 1).to_a }
    assert_equal total + 1, more.grep(/FROM "finance_transactions"/).size
    assert_operator more.size - (total + 1), :<=, 6, "lookups are bounded by distinct records, not by batches"
  end

  test "the first rows are available before the rest of the ledger is read" do
    varied_ledger(copies: 10)
    seen = nil
    export = report
    _, sql = statements do
      export.each_transaction_batch(batch_size: 10) do |batch|
        seen = batch.size
        break
      end
    end
    assert_equal 10, seen
    assert_equal 1, sql.grep(/FROM "finance_transactions"/).size
  end

  test "an export holds one batch of rows, not the history" do
    varied_ledger(copies: 60)
    GC.start
    held = []
    report.each_transaction_batch(batch_size: 50) do |_batch|
      GC.start
      held << ObjectSpace.each_object(Finance::Report::Row).count
    end
    assert_operator held.size, :>=, 12
    assert_operator held.max, :<=, 150, "rows of earlier batches are released (#{held.inspect})"
  end

  test "CSV in pieces is byte for byte the CSV built at once" do
    varied_ledger(copies: 3)
    expected = reference_csv(reference_rows(report))
    pieces = Finance::TransactionCsv.chunks(report.each_transaction_batch(batch_size: 7)).to_a
    assert_equal expected, pieces.join
    assert_equal expected.encoding, pieces.join.encoding
    assert_operator pieces.size, :>=, 5
    assert pieces.first.start_with?(Finance::TransactionCsv::BOM + "Date,")
    assert_equal expected, Finance::TransactionCsv.generate(reference_rows(report))
    assert_equal reference_csv([]), Finance::TransactionCsv.chunks([]).to_a.join
  end

  test "CSV pieces are produced as they are taken" do
    varied_ledger(copies: 5)
    pieces = Finance::TransactionCsv.chunks(report.each_transaction_batch(batch_size: 10))
    _, sql = statements { assert_equal 2, pieces.first(2).size }
    assert_equal 1, sql.grep(/FROM "finance_transactions"/).size, "the header and the first batch need one ledger read"
  end

  test "the streamed workbook is byte for byte the workbook built from in-memory rows" do
    varied_ledger(copies: 3)
    Finance::BalanceSync.call(user: @user)
    @profile.reload
    [Finance::Report::SHEETS, %w[transactions], %w[overview transactions]].each do |sheets|
      travel_to Time.utc(2026, 11, 30, 12, 0, 0) do
        expected = parts(ReferenceExcelReport.new(report, sheets: sheets).to_xlsx)
        actual = parts(Finance::ExcelReport.new(report, sheets: sheets).to_xlsx)
        assert_equal expected.keys, actual.keys, "parts for #{sheets.inspect}"
        expected.each { |name, body| assert_equal body, actual[name], "#{name} for #{sheets.inspect}" }
      end
    end
  end

  test "an empty period builds the same workbook as before" do
    travel_to Time.utc(2026, 11, 30, 12, 0, 0) do
      expected = parts(ReferenceExcelReport.new(report, sheets: %w[transactions]).to_xlsx)
      actual = parts(Finance::ExcelReport.new(report, sheets: %w[transactions]).to_xlsx)
      expected.each { |name, body| assert_equal body, actual[name], name }
    end
  end

  test "the workbook does not keep its transaction rows as cells" do
    varied_ledger(copies: 40)
    export = report
    live_cells = lambda do |builder|
      recorded = []
      Axlsx::Package.prepend(PackageRowCounter) unless Axlsx::Package < PackageRowCounter
      PackageRowCounter.recorder = recorded
      binary = builder.new(export, sheets: %w[transactions]).to_xlsx
      [binary, *recorded.last]
    ensure
      PackageRowCounter.recorder = nil
    end
    _, reference_rows, reference_cells = live_cells.call(ReferenceExcelReport)
    binary, rows, cells = live_cells.call(Finance::ExcelReport)
    assert_equal 401, reference_rows
    assert_operator reference_cells, :>=, 4_010, "the in-memory sheet holds ten cells a row"
    assert_equal 1, rows, "only the header row is an Axlsx row"
    assert_operator cells, :<, 400, "fewer live cells than rows when the package is written (#{cells})"
    assert_equal 401, XlsxReader.new(binary).rows("Transactions").size
  end

  test "an export keeps no batch in the request's query cache" do
    varied_ledger(copies: 10)
    export = report
    Finance::Transaction.cache do
      Finance::Transaction.lease_connection.clear_query_cache # what building the report and the ledger cached
      first = []
      export.each_transaction_batch(batch_size: 10) { |batch| first << batch.size }
      assert_equal 10, first.size
      assert_equal 0, Finance::Transaction.lease_connection.query_cache.size, "nothing the export read stays cached"
      cached = []
      capture = ->(_name, _start, _finish, _id, payload) { cached << payload[:sql] if payload[:cached] }
      ActiveSupport::Notifications.subscribed(capture, "sql.active_record") { export.each_transaction_row(batch_size: 10).to_a }
      assert_empty cached, "a second export reads the database again"
    end
  end

  test "rows exactly at batch boundaries, ties on the same day and an empty ledger" do
    assert_equal [], report.each_transaction_row(batch_size: 3).to_a
    assert_equal reference_csv([]), Finance::TransactionCsv.chunks(report.each_transaction_batch(batch_size: 3)).to_a.join
    12.times { |index| add(0, "Same day #{index}", "-1.00", bank_account: @checking) } # one date, order by id alone
    expected = reference_rows(report)
    [1, 2, 3, 4, 6, 12, 13].each do |batch_size|
      batches = report.each_transaction_batch(batch_size: batch_size).to_a
      assert_equal expected.map(&:to_h), batches.flatten.map(&:to_h), "batch size #{batch_size}"
      assert_equal (12.0 / batch_size).ceil, batches.size
      assert_equal reference_csv(expected), Finance::TransactionCsv.chunks(report.each_transaction_batch(batch_size: batch_size)).to_a.join
    end
  end

  test "a download the client abandons leaves no transaction open" do
    varied_ledger(copies: 5)
    taken = 0
    assert_raises(IOError) do
      Finance::TransactionCsv.chunks(report.each_transaction_batch(batch_size: 10)).each do
        taken += 1
        raise IOError, "client went away" if taken == 3
      end
    end
    assert_equal 3, taken
    assert_equal 1, Finance::Transaction.lease_connection.open_transactions, "only the test's own transaction"
  end

  test "a sheet cannot grow past the worksheet row limit" do
    workbook = Axlsx::Package.new.workbook
    sheet = workbook.add_worksheet(name: "t") { |s| s.add_row(["h"]) }
    rows = Finance::ExcelReport::StreamedRows.new(workbook, sheet)
    rows.instance_variable_set(:@count, Finance::ExcelReport::StreamedRows::ROW_LIMIT - 1)
    assert_raises(Finance::ExcelReport::StreamedRows::TooManyRows) { rows.add([["x", :string, 0]]) }
  end
end

# Outside a test transaction: the export opens its own read-only REPEATABLE READ transaction, so the batches of one
# download see the ledger as it was when the first batch was read, whatever is written meanwhile.
class Finance::ReportStreamingSnapshotTest < ActiveSupport::TestCase
  self.use_transactional_tests = false

  setup do
    @user = create(:user)
    @profile = Finance::Profile.create!(user: @user, currency: "USD")
    30.times { |index| entry("Entry #{index}", index) }
  end

  teardown do
    Finance::Transaction.where(user_id: @user.id).delete_all
    Finance::Profile.where(user_id: @user.id).delete_all
    @user.destroy!
  end

  def entry(description, days_ago)
    Finance::Transaction.create!(user: @user, booked_on: Date.new(2026, 11, 30) - days_ago, description: description, amount: "-1.00", category: "Shopping", entry_origin: "manual")
  end

  def report
    Finance::Report.new(user: @user, profile: @profile, period: Finance::DashboardPeriod.new(preset: "all_time"), balance_summary: {})
  end

  test "the batches of one export see one read-only snapshot and leave no transaction behind" do
    seen = []
    sql = []
    capture = ->(_name, _start, _finish, _id, payload) { sql << payload[:sql] if Thread.current == Thread.main }
    ActiveSupport::Notifications.subscribed(capture, "sql.active_record") do
      report.each_transaction_batch(batch_size: 10) do |batch|
        if seen.empty?
          # Another request changes the ledger between the first and the second batch.
          Thread.new do
            ActiveRecord::Base.connection_pool.with_connection do
              entry("Added during the export", 25)
              Finance::Transaction.where(user_id: @user.id, description: "Entry 29").update_all(deleted_at: Time.current)
            end
          end.join
        end
        seen.concat(batch)
      end
    end
    assert_equal (0..29).map { |index| "Entry #{index}" }, seen.map(&:description)
    assert sql.any? { |statement| statement.include?("BEGIN ISOLATION LEVEL REPEATABLE READ") }, sql.first(3).inspect
    assert_includes sql, "SET TRANSACTION READ ONLY"
    refute Finance::Transaction.lease_connection.transaction_open?
    after = report.each_transaction_row(batch_size: 10).map(&:description)
    assert_includes after, "Added during the export"
    refute_includes after, "Entry 29"
  end

  test "a download the client abandons rolls its transaction back" do
    taken = 0
    assert_raises(IOError) do
      Finance::TransactionCsv.chunks(report.each_transaction_batch(batch_size: 10)).each do
        taken += 1
        raise IOError, "client went away" if taken == 2
      end
    end
    refute Finance::Transaction.lease_connection.transaction_open?
  end
end

# The CSV download as a browser receives it: streamed (no Content-Length, no ETag computed from the body), not
# cacheable, the same bytes as before, and only the signed-in person's rows.
class Finance::ReportStreamingDownloadTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar
  include ReportStreamingReference

  test "the CSV keeps the request language when Rack reads its body after the action" do
    user = create(:user, locale: "es")
    account = Finance::BankAccount.create!(user: user, identity_key: "b" * 64, bank_name: "Bank",
      name: "Checking", last4: "1111", kind: "cash", currency: "USD")
    Finance::Transaction.create!(user: user, bank_account: account, booked_on: user.finance_today,
      description: "Lunch", amount: "-2.50", entry_origin: "manual")
    sign_in user
    get download_finance_report_path(export_format: "csv", preset: "all_time", locale: "es")
    assert_response :success
    assert_includes response.body, I18n.with_locale(:es) { account.display_name }
  end

  test "the CSV download is streamed with the old bytes and headers" do
    user = create(:user)
    other = create(:user)
    5.times { |index| Finance::Transaction.create!(user: user, booked_on: user.finance_today - index, description: "Mine #{index}", amount: "-2.50", category: "Shopping", entry_origin: "manual") }
    Finance::Transaction.create!(user: other, booked_on: other.finance_today, description: "Not mine", amount: "-9.00", category: "Shopping", entry_origin: "manual")
    sign_in user
    get download_finance_report_path(export_format: "csv", preset: "all_time")
    assert_response :success
    assert_equal "text/csv; charset=utf-8", response.headers["Content-Type"]
    assert_match(/\Aattachment; filename="billieweather-report-all-time-\d{4}-\d{2}-\d{2}\.csv"/, response.headers["Content-Disposition"])
    assert_includes response.headers["Cache-Control"], "no-store"
    # The test session buffers the body and adds a Content-Length; what the server sends is the controller's response.
    sent = controller.response
    refute sent.stream.respond_to?(:to_ary), "a body Rack::ETag or a server could buffer"
    assert_nil sent.headers["Content-Length"]
    assert_nil sent.headers["ETag"]
    profile = Finance::Profile.find_by!(user: user)
    report = Finance::Report.new(user: user, profile: profile, period: Finance::DashboardPeriod.new(preset: "all_time"), balance_summary: {})
    assert_equal reference_csv(reference_rows(report)).b, response.body.b
    refute_includes response.body, "Not mine"
  end
end
