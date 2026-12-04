require "test_helper"

class Finance::ForecastAssumptionsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user)
    @snapshot = Finance::ForecastSnapshot.create!(user: @user, generated_at: Time.current, generated_on: Date.current, days: 30,
      requested_engine: "linear", method: "linear", currency: "USD", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
    @assumption = Finance::ForecastAssumption.create!(user: @user, forecast_snapshot: @snapshot, kind: "recurring_occurrence",
      source_kind: "recurring_rule", source_id: 1, expected_on: Date.current + 5, expected_amount: "100.00", currency: "USD")
    sign_in @user
  end

  test "update confirms the assumption and redirects back to the forecast" do
    patch finance_forecast_assumption_path(@assumption), params: {forecast_assumption: {status: "confirmed"}}
    assert_redirected_to finance_forecast_path
    assert_equal "confirmed", @assumption.reload.status
  end

  test "update disputes the assumption with a reason" do
    patch finance_forecast_assumption_path(@assumption), params: {forecast_assumption: {status: "disputed", dispute_reason: "wont_happen"}}
    assert_redirected_to finance_forecast_path
    @assumption.reload
    assert_equal "disputed", @assumption.status
    assert_equal "wont_happen", @assumption.dispute_reason
  end

  test "update rejects an unknown status without changing the row" do
    patch finance_forecast_assumption_path(@assumption), params: {forecast_assumption: {status: "not_a_real_status"}}
    assert_redirected_to finance_forecast_path
    assert_equal "unconfirmed", @assumption.reload.status
  end

  test "destroy withdraws rather than deleting" do
    @assumption.confirm!
    delete finance_forecast_assumption_path(@assumption)
    assert_redirected_to finance_forecast_path
    @assumption.reload
    assert_equal "unconfirmed", @assumption.status
    assert @assumption.withdrawn?
  end

  test "cannot act on another user's assumption" do
    other_snapshot = Finance::ForecastSnapshot.create!(user: create(:onboarded_user), generated_at: Time.current, generated_on: Date.current,
      days: 30, requested_engine: "linear", method: "linear", currency: "USD", balance_available: true, balance_complete: true,
      has_history: true, data_readiness: "ready")
    other_assumption = Finance::ForecastAssumption.create!(user: other_snapshot.user, forecast_snapshot: other_snapshot, kind: "recurring_occurrence",
      source_kind: "recurring_rule", source_id: 1, expected_on: Date.current + 5, expected_amount: "100.00", currency: "USD")
    patch finance_forecast_assumption_path(other_assumption), params: {forecast_assumption: {status: "confirmed"}}
    assert_response :not_found
    assert_equal "unconfirmed", other_assumption.reload.status
  end

  test "confirming creates an audit event" do
    assert_difference -> { Finance::AuditEvent.where(user: @user).count }, 1 do
      patch finance_forecast_assumption_path(@assumption), params: {forecast_assumption: {status: "confirmed"}}
    end
  end
end
