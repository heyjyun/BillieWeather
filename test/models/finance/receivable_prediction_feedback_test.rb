require "test_helper"

class FinanceReceivablePredictionFeedbackTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic Client")
    @invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "100.00", currency: "USD",
      issued_on: Date.new(2026, 10, 1), due_on: Date.new(2026, 10, 31))
    @snapshot = Finance::ReceivablePredictionSnapshot.create!(user: @user, invoice: @invoice, customer: @customer,
      generated_at: Time.utc(2026, 11, 5, 9, 0), generated_on: Date.new(2026, 11, 5), outstanding_amount: @invoice.outstanding,
      currency: "USD", due_on: @invoice.due_on, features_version: "receivables-features-v1", scorer_version: "baseline-heuristic-v1",
      risk_level: "medium", risk_basis: "model", confidence: "medium")
  end

  test "looks_right needs no reasons" do
    feedback = Finance::ReceivablePredictionFeedback.create!(user: @user, invoice: @invoice, prediction_snapshot: @snapshot, verdict: "looks_right")
    assert_equal [], feedback.reasons
  end

  test "disagreement can carry structured reasons and a note" do
    feedback = Finance::ReceivablePredictionFeedback.create!(user: @user, invoice: @invoice, prediction_snapshot: @snapshot,
      verdict: "too_high", reasons: ["customer_usually_late", "payment_promised"], note: "They always pay within a week of due")
    assert_equal %w[customer_usually_late payment_promised], feedback.reasons
  end

  test "looks_right rejects reasons, since there is nothing to explain" do
    feedback = Finance::ReceivablePredictionFeedback.new(user: @user, invoice: @invoice, prediction_snapshot: @snapshot,
      verdict: "looks_right", reasons: ["other"])
    refute feedback.valid?
  end

  test "unknown reason codes and verdicts are rejected" do
    refute Finance::ReceivablePredictionFeedback.new(user: @user, invoice: @invoice, prediction_snapshot: @snapshot,
      verdict: "too_low", reasons: ["made_up_reason"]).valid?
    refute Finance::ReceivablePredictionFeedback.new(user: @user, invoice: @invoice, prediction_snapshot: @snapshot, verdict: "unsure").valid?
  end

  test "note has a length limit" do
    refute Finance::ReceivablePredictionFeedback.new(user: @user, invoice: @invoice, prediction_snapshot: @snapshot,
      verdict: "looks_right", note: "x" * 501).valid?
  end

  test "feedback is immutable once persisted" do
    feedback = Finance::ReceivablePredictionFeedback.create!(user: @user, invoice: @invoice, prediction_snapshot: @snapshot, verdict: "looks_right")
    assert_raises(ActiveRecord::ReadOnlyRecord) { feedback.update(verdict: "too_high") }
  end

  test "cannot reference another owner's invoice or snapshot" do
    other = create(:user)
    feedback = Finance::ReceivablePredictionFeedback.new(user: other, invoice: @invoice, prediction_snapshot: @snapshot, verdict: "looks_right")
    refute feedback.valid?
  end

  test "agreement feeds the BAIE learning worker as a confirmation, disagreement as a correction" do
    assert_difference -> { Finance::LearningEvent.where(kind: "user_review").count } => 1 do
      Finance::ReceivablePredictionFeedback.create!(user: @user, invoice: @invoice, prediction_snapshot: @snapshot, verdict: "looks_right")
    end
    assert_difference -> { Finance::LearningEvent.where(kind: "correction").count } => 1 do
      Finance::ReceivablePredictionFeedback.create!(user: @user, invoice: @invoice, prediction_snapshot: @snapshot,
        verdict: "too_high", reasons: ["customer_usually_late"])
    end
  end
end
