require "test_helper"

class FinanceForecastAssumptionBuilderTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @snapshot = Finance::ForecastSnapshot.create!(user: @user, generated_at: Time.current, generated_on: Date.current,
      days: 30, requested_engine: "linear", method: "linear", currency: "USD", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
  end

  def forecast(recurring_occurrences: [], expected_collections: [])
    {recurring_occurrences: recurring_occurrences, expected_collections: expected_collections}
  end

  test "builds one assumption per recurring occurrence and expected collection" do
    rows = Finance::ForecastAssumptionBuilder.build!(user: @user, snapshot: @snapshot, forecast: forecast(
      recurring_occurrences: [{rule_id: 7, date: Date.current + 5, amount: BigDecimal(-100), currency: "USD", amount_kind: "fixed"}],
      expected_collections: [{invoice_id: 9, expected_on: Date.current + 10, expected_amount: BigDecimal("250.00"), currency: "USD", confidence: "high"}]
    ))
    assert_equal 2, rows.size
    recurring = Finance::ForecastAssumption.for_user(@user).find_by(kind: "recurring_occurrence")
    assert_equal "recurring_rule", recurring.source_kind
    assert_equal 7, recurring.source_id
    assert_equal BigDecimal(-100), recurring.expected_amount
    assert_equal "known", recurring.confidence
    collection = Finance::ForecastAssumption.for_user(@user).find_by(kind: "expected_collection")
    assert_equal "receivable_invoice", collection.source_kind
    assert_equal 9, collection.source_id
    assert_equal "high", collection.confidence
  end

  test "an estimated or variable recurring amount is marked estimated, not known" do
    Finance::ForecastAssumptionBuilder.build!(user: @user, snapshot: @snapshot, forecast: forecast(
      recurring_occurrences: [{rule_id: 1, date: Date.current + 5, amount: BigDecimal(-50), currency: "USD", amount_kind: "variable"}]
    ))
    assert_equal "estimated", Finance::ForecastAssumption.for_user(@user).sole.confidence
  end

  test "idempotent: capturing the same forecast twice never duplicates an assumption" do
    data = forecast(recurring_occurrences: [{rule_id: 1, date: Date.current + 5, amount: BigDecimal(-50), currency: "USD", amount_kind: "fixed"}])
    2.times { Finance::ForecastAssumptionBuilder.build!(user: @user, snapshot: @snapshot, forecast: data) }
    assert_equal 1, Finance::ForecastAssumption.for_user(@user).count
  end

  test "a build failure is logged and never raises into the caller" do
    assert_nothing_raised do
      result = Finance::ForecastAssumptionBuilder.build!(user: @user, snapshot: @snapshot, forecast: forecast(
        recurring_occurrences: [{rule_id: 1, date: Date.current + 5, amount: BigDecimal(-50), currency: "USD", amount_kind: "fixed"}]
      ).merge(recurring_occurrences: [{rule_id: 1, date: Date.current + 5, amount: BigDecimal(-50), currency: nil, amount_kind: "fixed"}]))
      assert_equal [], result
    end
  end
end
