require "test_helper"

# "Does this prediction look right?" (Receivables Intelligence 2.0, spec §7).
class Finance::ReceivablePredictionFeedbacksControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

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
    sign_in @user
    get finance_receivables_path
    assert_response :success
  end

  test "agreeing with a prediction needs no reasons" do
    assert_difference -> { Finance::ReceivablePredictionFeedback.count } => 1 do
      post finance_receivable_prediction_feedbacks_path, params: {prediction_snapshot_id: @snapshot.id,
                                                                  receivable_prediction_feedback: {verdict: "looks_right"}}
    end
    assert_redirected_to finance_receivables_path
    feedback = Finance::ReceivablePredictionFeedback.last
    assert_equal "looks_right", feedback.verdict
    assert_empty feedback.reasons
  end

  test "disagreeing requires a known reason and is immutable once saved" do
    post finance_receivable_prediction_feedbacks_path, params: {prediction_snapshot_id: @snapshot.id,
                                                                receivable_prediction_feedback: {verdict: "too_high", reasons: ["customer_usually_late"], note: "Always pays late"}}
    feedback = Finance::ReceivablePredictionFeedback.last
    assert_equal %w[customer_usually_late], feedback.reasons
    assert_raises(ActiveRecord::ReadOnlyRecord) { feedback.update(note: "changed") }
  end

  test "a changed mind is a new row, not an edit" do
    post finance_receivable_prediction_feedbacks_path, params: {prediction_snapshot_id: @snapshot.id,
                                                                receivable_prediction_feedback: {verdict: "looks_right"}}
    post finance_receivable_prediction_feedbacks_path, params: {prediction_snapshot_id: @snapshot.id,
                                                                receivable_prediction_feedback: {verdict: "too_low", reasons: ["financial_difficulty"]}}
    assert_equal 2, Finance::ReceivablePredictionFeedback.where(prediction_snapshot: @snapshot).count
  end

  test "another person's snapshot is a 404, not a validation error" do
    sign_out @user
    sign_in @other
    get finance_receivables_path
    post finance_receivable_prediction_feedbacks_path, params: {prediction_snapshot_id: @snapshot.id,
                                                                receivable_prediction_feedback: {verdict: "looks_right"}}
    assert_response :not_found
    assert_empty Finance::ReceivablePredictionFeedback.where(user: @other)
  end
end
