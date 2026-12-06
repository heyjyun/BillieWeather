require "test_helper"

class FinanceForecastAssumptionTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @snapshot = Finance::ForecastSnapshot.create!(user: @user, generated_at: Time.current, generated_on: Date.current,
      days: 30, requested_engine: "linear", method: "linear", currency: "USD", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
  end

  def build_assumption(**overrides)
    Finance::ForecastAssumption.new({user: @user, forecast_snapshot: @snapshot, kind: "recurring_occurrence", source_kind: "recurring_rule",
                                     source_id: 1, expected_on: Date.current + 5, expected_amount: "100.00", currency: "USD", confidence: "known"}.merge(overrides))
  end

  test "a valid assumption can be created" do
    assert build_assumption.save
  end

  test "unknown kind, status, dispute_reason or confidence are rejected" do
    refute build_assumption(kind: "not_a_kind").valid?
    refute build_assumption(status: "not_a_status").valid?
    refute build_assumption(confidence: "not_a_confidence").valid?
    refute build_assumption(status: "disputed", dispute_reason: "not_a_reason").valid?
  end

  test "a dispute_reason is only allowed while disputed" do
    refute build_assumption(status: "unconfirmed", dispute_reason: "wont_happen").valid?
    assert build_assumption(status: "disputed", dispute_reason: "wont_happen").valid?
  end

  test "cannot reference another owner's snapshot or matched transaction" do
    other = create(:user)
    refute build_assumption(user: other).valid?
    other_statement = Finance::Statement.create!(user: other, filename: "t.csv", currency: "USD", sha256: "b" * 64, transaction_count: 1)
    other_transaction = Finance::Transaction.create!(user: other, statement: other_statement, booked_on: Date.current, description: "x", amount: "1.00")
    refute build_assumption(matched_transaction: other_transaction).valid?
  end

  test "confirm! sets status and confirmed_at, clearing any dispute" do
    assumption = build_assumption(status: "disputed", dispute_reason: "wont_happen", disputed_at: Time.current)
    assumption.save!(validate: false)
    assumption.confirm!
    assert_equal "confirmed", assumption.status
    assert assumption.confirmed?
    assert_nil assumption.dispute_reason
    refute_nil assumption.confirmed_at
  end

  test "dispute! sets status, reason and disputed_at, clearing any confirmation" do
    assumption = build_assumption
    assumption.save!
    assumption.confirm!
    assumption.dispute!("different_amount")
    assert_equal "disputed", assumption.status
    assert assumption.disputed?
    assert_equal "different_amount", assumption.dispute_reason
    assert_nil assumption.confirmed_at
  end

  test "withdraw! returns to unconfirmed without deleting the row, recording when" do
    assumption = build_assumption
    assumption.save!
    assumption.confirm!
    assumption.withdraw!
    assert_equal "unconfirmed", assumption.status
    assert assumption.withdrawn?
    assert_equal assumption, Finance::ForecastAssumption.for_user(@user).sole
  end

  test "match! records the matched transaction and status" do
    statement = Finance::Statement.create!(user: @user, filename: "t.csv", currency: "USD", sha256: "c" * 64, transaction_count: 1)
    transaction = Finance::Transaction.create!(user: @user, statement: statement, booked_on: Date.current, description: "x", amount: "100.00")
    assumption = build_assumption
    assumption.save!
    assumption.match!(transaction)
    assert_equal "matched", assumption.status
    assert_equal transaction, assumption.matched_transaction
  end

  test "the same event is deduplicated at the database level" do
    build_assumption.save!
    assert_raises(ActiveRecord::RecordNotUnique) { build_assumption.save!(validate: false) }
  end
end
