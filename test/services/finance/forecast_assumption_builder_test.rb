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

  test "re-capturing an existing snapshot reads its assumptions once and creates only what is missing" do
    one = {rule_id: 1, date: Date.current + 5, amount: BigDecimal(-50), currency: "USD", amount_kind: "fixed"}
    two = {rule_id: 2, date: Date.current + 6, amount: BigDecimal(-60), currency: "USD", amount_kind: "fixed"}
    first = Finance::ForecastAssumptionBuilder.build!(user: @user, snapshot: @snapshot, forecast: forecast(recurring_occurrences: [one, two]))

    selects = 0
    counter = ->(*, payload) { selects += 1 if payload[:sql].start_with?("SELECT") && !payload[:cached] }
    again = ActiveSupport::Notifications.subscribed(counter, "sql.active_record") do
      # The date as a string (as JSON round-trips deliver it) is the same key as the stored Date.
      Finance::ForecastAssumptionBuilder.build!(user: @user, snapshot: @snapshot,
        forecast: forecast(recurring_occurrences: [one.merge(date: one[:date].iso8601), two]))
    end
    assert_equal 1, selects
    assert_equal first.map(&:id), again.map(&:id)

    three = {rule_id: 3, date: Date.current + 7, amount: BigDecimal(-70), currency: "USD", amount_kind: "fixed"}
    rows = Finance::ForecastAssumptionBuilder.build!(user: @user, snapshot: @snapshot, forecast: forecast(recurring_occurrences: [one, two, three]))
    assert_equal first.map(&:id), rows.first(2).map(&:id)
    assert_equal 3, Finance::ForecastAssumption.for_user(@user).where(forecast_snapshot: @snapshot).count
  end

  test "another person's assumptions on the same snapshot id are never reused" do
    other = create(:user)
    other_snapshot = Finance::ForecastSnapshot.create!(user: other, generated_at: Time.current, generated_on: Date.current,
      days: 30, requested_engine: "linear", method: "linear", currency: "USD", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
    occurrence = {rule_id: 1, date: Date.current + 5, amount: BigDecimal(-50), currency: "USD", amount_kind: "fixed"}
    theirs = Finance::ForecastAssumptionBuilder.build!(user: other, snapshot: other_snapshot, forecast: forecast(recurring_occurrences: [occurrence]))
    mine = Finance::ForecastAssumptionBuilder.build!(user: @user, snapshot: @snapshot, forecast: forecast(recurring_occurrences: [occurrence]))
    refute_equal theirs.map(&:id), mine.map(&:id)
    assert_equal [@user.id], mine.map(&:user_id)
  end
end
