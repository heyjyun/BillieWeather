require "test_helper"

class FinanceForecastSnapshotTest < ActiveSupport::TestCase
  setup { @user = create(:user) }

  def build_snapshot(**overrides)
    Finance::ForecastSnapshot.new({
      user: @user, generated_at: Time.utc(2026, 11, 5, 9, 0), generated_on: Date.new(2026, 11, 5),
      days: 30, requested_engine: "linear", method: "linear", income_adjustment: 0, expense_adjustment: 0,
      currency: "USD", starting_balance: "1000.00", balance_available: true, balance_complete: true, has_history: true,
      history_days: 90, daily_income: "20.00", daily_expenses: "15.00", projected_ending_balance: "1150.00",
      points: [{"date" => "2026-11-05", "balance" => "1000.00"}], assumptions: ["Example assumption."], data_readiness: "ready"
    }.merge(overrides))
  end

  test "a valid snapshot can be created and is immutable once persisted" do
    snapshot = build_snapshot
    assert snapshot.save
    assert_raises(ActiveRecord::ReadOnlyRecord) { snapshot.update(starting_balance: "9999.00") }
    assert_equal BigDecimal("1000.00"), snapshot.reload.starting_balance
  end

  test "a second snapshot for the same person, day and request shape is rejected" do
    build_snapshot.save!
    duplicate = build_snapshot(generated_at: Time.utc(2026, 11, 5, 17, 0))
    assert_raises(ActiveRecord::RecordNotUnique) { duplicate.save!(validate: false) }
  end

  test "a different horizon, engine or scenario adjustment on the same day is a separate snapshot" do
    build_snapshot.save!
    assert build_snapshot(days: 60).save
    assert build_snapshot(requested_engine: "prophet", method: "prophet").save
    assert build_snapshot(income_adjustment: 10).save
  end

  test "a snapshot the next day is allowed and both remain" do
    build_snapshot.save!
    build_snapshot(generated_at: Time.utc(2026, 11, 6, 9, 0), generated_on: Date.new(2026, 11, 6)).save!
    assert_equal 2, Finance::ForecastSnapshot.for_user(@user).count
  end

  test "days, engine and data readiness are constrained" do
    refute build_snapshot(days: 0).valid?
    refute build_snapshot(days: 91).valid?
    refute build_snapshot(requested_engine: "made_up").valid?
    refute build_snapshot(data_readiness: "great").valid?
  end

  test "ending_on and mature_for? follow the horizon" do
    snapshot = build_snapshot
    snapshot.save!
    assert_equal Date.new(2026, 12, 5), snapshot.ending_on
    refute snapshot.mature_for?(as_of: Date.new(2026, 12, 4))
    assert snapshot.mature_for?(as_of: Date.new(2026, 12, 5))
  end
end
