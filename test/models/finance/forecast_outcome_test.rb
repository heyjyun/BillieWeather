require "test_helper"

class FinanceForecastOutcomeTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @snapshot = Finance::ForecastSnapshot.create!(user: @user, generated_at: Time.current, generated_on: Date.current - 40,
      days: 30, requested_engine: "linear", method: "linear", currency: "USD", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
  end

  def build_outcome(**overrides)
    Finance::ForecastOutcome.new({user: @user, forecast_snapshot: @snapshot, state: "verified", evaluated_at: Time.current,
                                  horizon_days: 30, currency: "USD", error_causes: ["unexpected_income"]}.merge(overrides))
  end

  test "a valid outcome can be created" do
    assert build_outcome.save
  end

  test "unknown states and error causes are rejected" do
    refute build_outcome(state: "maybe").valid?
    refute build_outcome(error_causes: ["because_i_said_so"]).valid?
  end

  test "terminal? is true only for verified and insufficient_data" do
    assert build_outcome(state: "verified").terminal?
    assert build_outcome(state: "insufficient_data").terminal?
    refute build_outcome(state: "pending").terminal?
    refute build_outcome(state: "partially_observed").terminal?
  end

  test "one outcome per snapshot, updated in place as reconciliation progresses" do
    outcome = build_outcome(state: "partially_observed")
    outcome.save!
    outcome.update!(state: "verified")
    assert_equal 1, Finance::ForecastOutcome.for_user(@user).count
    assert_equal "verified", outcome.reload.state
  end

  test "cannot reference another owner's snapshot" do
    other = create(:user)
    refute build_outcome(user: other).valid?
  end
end
