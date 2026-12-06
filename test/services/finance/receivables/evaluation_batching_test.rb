require "test_helper"

# Evaluation loads its mature snapshots once (shortest horizon) and selects each horizon's and the
# payment-date error's rows from that list. This compares the whole result with the per-query
# selection it replaces, on snapshots of mixed ages, missing probabilities, missing expected dates
# and several snapshots per invoice.
class FinanceReceivablesEvaluationBatchingTest < ActiveSupport::TestCase
  # The selection before batching: one query per horizon and one for the payment-date error.
  class PerQuery < Finance::Receivables::Evaluation
    def to_h
      generated = Finance::ReceivablePredictionSnapshot.for_user(@user).count
      scored = Finance::ReceivablePredictionSnapshot.for_user(@user).where.not(probability_30: nil).count
      super.merge(generated_predictions: generated, scored_predictions: scored,
        prediction_coverage: generated.positive? ? (scored.to_f / generated).round(4) : nil)
    end

    private

    def mature_snapshots(horizon, column)
      all = Finance::ReceivablePredictionSnapshot.for_user(@user)
        .where("generated_on <= ?", @as_of - horizon).where.not(column => nil)
        .includes(invoice: :payments).order(:invoice_id, :generated_on, :id).to_a
      all.group_by(&:invoice_id).map { |_invoice_id, group| group.first }
    end

    def old_enough(days)
      Finance::ReceivablePredictionSnapshot.for_user(@user).where("generated_on <= ?", @as_of - days)
        .includes(invoice: :payments).order(:invoice_id, :generated_on, :id).to_a
    end
  end

  setup do
    @user = create(:user)
    @today = Date.new(2026, 11, 30)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
  end

  def invoice(issued_on) = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "100.00", currency: "USD",
    issued_on: issued_on, due_on: issued_on + 25)

  def snapshot(invoice, generated_on, p30: "0.6", p60: "0.5", p90: "0.4", expected: generated_on + 20)
    Finance::ReceivablePredictionSnapshot.create!(user: @user, invoice: invoice, customer: @customer,
      generated_at: generated_on.to_time, generated_on: generated_on, outstanding_amount: invoice.amount, currency: "USD",
      due_on: invoice.due_on, features_version: "receivables-features-v1", scorer_version: "baseline-heuristic-v1",
      probability_30: p30, probability_60: p60, probability_90: p90,
      expected_payment_on: expected, risk_level: "medium", risk_basis: "model", confidence: "medium")
  end

  def build
    [120, 95, 70, 45, 31, 20].each_with_index do |age, index|
      5.times do |n|
        generated_on = @today - age
        record = invoice(generated_on - 30)
        record.record_payment!(amount: record.amount, received_on: generated_on + 5 + 12 * n) if n < 4
        snapshot(record, generated_on, p30: (n == 1) ? nil : "0.6", p60: (n == 2) ? nil : "0.5", expected: (n == 4) ? nil : generated_on + 9)
        snapshot(record, generated_on + 3, p30: "0.7") if index.even? # a later snapshot of the same invoice
      end
    end
    other = create(:user)
    other_customer = Finance::ReceivableCustomer.create!(user: other, name: "Other")
    other_invoice = Finance::ReceivableInvoice.create!(user: other, customer: other_customer, amount: "50", currency: "USD", issued_on: @today - 200, due_on: @today - 180)
    Finance::ReceivablePredictionSnapshot.create!(user: other, invoice: other_invoice, customer: other_customer, generated_at: (@today - 150).to_time,
      generated_on: @today - 150, outstanding_amount: 50, currency: "USD", due_on: @today - 180, features_version: "receivables-features-v1",
      scorer_version: "baseline-heuristic-v1", probability_30: "0.1", probability_60: "0.1", probability_90: "0.1", risk_level: "high", risk_basis: "model", confidence: "low")
  end

  test "the result equals the per-query selection, empty and populated, at several dates" do
    assert_equal PerQuery.new(@user, as_of: @today).to_h, Finance::Receivables::Evaluation.for(@user, as_of: @today)
    build
    [@today, @today - 10, @today - 40, @today + 30].each do |as_of|
      assert_equal PerQuery.new(@user, as_of: as_of).to_h, Finance::Receivables::Evaluation.for(@user, as_of: as_of), as_of.to_s
    end
    result = Finance::Receivables::Evaluation.for(@user, as_of: @today + 30)
    assert_equal "ok", result[:by_horizon][30][:status]
    assert_equal "ok", result[:payment_date_error][:status]
  end

  test "snapshots are read once for every horizon" do
    build
    selects = []
    callback = ->(*, payload) { selects << payload[:sql] if payload[:sql].include?('FROM "finance_receivable_prediction_snapshots"') }
    ActiveSupport::Notifications.subscribed(callback, "sql.active_record") { Finance::Receivables::Evaluation.for(@user, as_of: @today) }
    assert_equal 2, selects.size, selects.join("\n")
  end
end
