require "test_helper"
require_relative "support"

# BAIE_TOOL_COVERAGE.md — Financial Overview: the same book and date range reconciles across the page
# (dashboard JSON sections), the aggregate (billie_financial_summary through Ask Billie) and the command
# (spending.query / income.query through the command endpoint). Provider and System 2 are MOCKED.
class BaieToolVerification::OverviewParityTest < ActionDispatch::IntegrationTest
  include BaieToolVerification

  NOVEMBER = "2026-11-01..2026-11-30"

  setup do
    setup_owners
    nov = Date.new(2026, 11, 10)
    entry(@owner, nov, "3000.00", kind: "income", category: "Salary", description: "SYNTHETIC PAYROLL")
    entry(@owner, nov, "-120.50", kind: "expense", category: "Food & dining")
    entry(@owner, nov + 1, "-79.50", kind: "expense", category: "Transport")
    entry(@owner, nov + 2, "20.00", kind: "refund", category: "Food & dining")
    entry(@owner, nov + 3, "-500.00", kind: "expense", category: "Shopping", excluded: true)
    entry(@owner, nov + 3, "-300.00", kind: "expense", category: "Shopping", deleted_at: Time.current)
    entry(@owner, nov + 4, "-1000.00", kind: "transfer", category: "Transfers")
    entry(@owner, Date.new(2026, 10, 30), "-999.00", kind: "expense", category: "Shopping")
    entry(@intruder, nov, "-777.77", kind: "expense", category: "Food & dining")
    entry(@intruder, nov, "5555.00", kind: "income", category: "Salary")
  end

  def page(section, currency: "USD")
    sign_in @owner
    get finance_dashboard_path(format: :json, section: section, preset: "custom", start_date: "2026-11-01", end_date: "2026-11-30", currency: currency)
    assert_response :success
    response.parsed_body
  end

  def page_totals(currency: "USD")
    expenses = page("spending", currency: currency).sum { |row| row["amount"] }
    income = page("flow", currency: currency).select { |row| row["date"].between?("2026-11-01", "2026-11-30") }.sum { |row| row["income"] }
    [BigDecimal(income) / 100, BigDecimal(expenses) / 100]
  end

  def command_amount(intent)
    events = command!([step(intent, {"period" => NOVEMBER})])
    assert_equal "command.completed", events.last["event"], events.last.inspect
    events.last.dig("payload", "cards").sole
  end

  def november(summary) = summary.dig("data", "monthly").find { |month| month["month"] == "2026-11-01" }

  test "single-currency book: page, aggregate and command agree; excluded, deleted, transfer and out-of-range rows never count" do
    income, expenses = page_totals
    assert_equal [BigDecimal("3000"), BigDecimal("180")], [income, expenses]
    spending = command_amount("spending.query")
    earned = command_amount("income.query")
    assert_equal ["180.00", "USD", 0], spending.values_at("amount", "currency", "missing")
    assert_equal "3000.00", earned["amount"]
    summary = ask_read!("billie_financial_summary")
    assert_equal ["3000.00", "180.00"], november(summary).values_at("income", "expenses")
    assert_equal 0, summary.dig("data", "missing_valuations")
    refute_includes summary.to_json, "777.77", "the other owner's rows are scoped out before aggregation"
    refute_includes summary.to_json, "5555"
  end

  test "mixed currency with a rate: the page shows each currency natively; command and aggregate convert at the booking-date rate" do
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "EUR" => "0.8"}, provider: "Fixture",
      effective_on: Date.new(2026, 11, 14), fetched_at: Time.now.utc.iso8601), synchronized_at: Time.now.utc)
    entry(@owner, Date.new(2026, 11, 15), "-50.00", kind: "expense", category: "Food & dining", currency: "EUR")
    assert_equal BigDecimal("180"), page_totals(currency: "USD").last, "the USD page never mixes in EUR rows"
    assert_equal BigDecimal("50"), page_totals(currency: "EUR").last
    spending = command_amount("spending.query")
    assert_equal ["242.50", 0], spending.values_at("amount", "missing"), "50 EUR at 0.8 EUR/USD = 62.50 USD"
    assert_equal ["3000.00", "242.50"], november(ask_read!("billie_financial_summary")).values_at("income", "expenses")
  end

  test "mixed currency without a rate: the command withholds the total and the aggregate labels the gap; nothing is coerced to zero" do
    entry(@owner, Date.new(2026, 11, 15), "-50.00", kind: "expense", category: "Food & dining", currency: "EUR")
    spending = command_amount("spending.query")
    assert_nil spending["amount"], "a total with an unvalued foreign row is never presented as complete"
    assert_equal ["180.00", 1], spending.values_at("known_amount", "missing")
    summary = ask_read!("billie_financial_summary")
    assert_equal 1, summary.dig("data", "missing_valuations")
    assert_equal "180.00", november(summary)["expenses"], "known part only, labelled by missing_valuations"
    assert_equal BigDecimal("50"), page_totals(currency: "EUR").last
  end
end
