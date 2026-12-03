require "test_helper"

class ClientApi::V1::ReceivablePredictionFeedbacksControllerTest < ActionDispatch::IntegrationTest
  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
    @invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "500.00", currency: "USD",
      issued_on: Date.current - 30, due_on: Date.current - 5)
    @snapshot = Finance::ReceivablePredictionSnapshot.create!(user: @user, invoice: @invoice, customer: @customer,
      generated_at: Time.current, generated_on: Date.current, outstanding_amount: @invoice.amount, currency: "USD",
      due_on: @invoice.due_on, features_version: "receivables-features-v1", scorer_version: "baseline-heuristic-v1",
      probability_30: "0.5", risk_level: "medium", risk_basis: "model", confidence: "medium")
    @other = create(:onboarded_user, usage_region: "US")
    @auth = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(@user).first}"}
  end

  test "submitting agreement" do
    post "/api/client/v1/finance/receivable_prediction_feedbacks", params: {prediction_snapshot_id: @snapshot.id, verdict: "looks_right"}, headers: @auth
    assert_response :created
    assert_equal 1, Finance::ReceivablePredictionFeedback.count
  end

  test "submitting disagreement with reasons" do
    post "/api/client/v1/finance/receivable_prediction_feedbacks",
      params: {prediction_snapshot_id: @snapshot.id, verdict: "too_high", reasons: ["customer_usually_late"]}, headers: @auth
    assert_response :created
    assert_equal %w[customer_usually_late], Finance::ReceivablePredictionFeedback.last.reasons
  end

  test "an unknown verdict is rejected" do
    post "/api/client/v1/finance/receivable_prediction_feedbacks", params: {prediction_snapshot_id: @snapshot.id, verdict: "nonsense"}, headers: @auth
    assert_response :unprocessable_entity
  end

  test "another person's snapshot is a 404" do
    post "/api/client/v1/finance/receivable_prediction_feedbacks", params: {prediction_snapshot_id: @snapshot.id, verdict: "looks_right"},
      headers: {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(@other).first}"}
    assert_response :not_found
  end
end
