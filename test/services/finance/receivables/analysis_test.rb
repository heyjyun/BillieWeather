require "test_helper"

class FinanceReceivablesAnalysisTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, currency: "USD")
    @today = Date.new(2026, 11, 30)
    @acme = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
  end

  def invoice(customer: @acme, amount: 100, issued: @today - 60, due: @today - 30, user: @user, number: nil)
    Finance::ReceivableInvoice.create!(user: user, customer: customer, amount: amount, currency: "USD", issued_on: issued, due_on: due, number: number)
  end

  def paid_invoice(days_late:, amount: 100, due: @today - 120)
    record = invoice(amount: amount, issued: due - 30, due: due)
    record.record_payment!(amount: amount, received_on: due + days_late)
    record
  end

  def analysis(as_of: @today) = Finance::Receivables::Analysis.new(user: @user, as_of: as_of).to_h

  def row(result, record) = result[:invoices].find { |item| item[:id] == record.id }

  test "no invoices at all is insufficient data with zero totals" do
    result = analysis
    assert_equal "insufficient_data", result[:status]
    assert_equal "0.00", result[:totals][:total_receivables]
    assert_nil result[:totals][:estimated_loss]
    assert_equal false, result[:model][:calibrated]
    assert_equal "baseline-heuristic-v1", result[:model][:name]
    JSON.generate(result) # JSON-safe
  end

  test "a customer without enough settled invoices gets no probabilities, only an aging-based risk level" do
    paid_invoice(days_late: 0)
    paid_invoice(days_late: 2)
    open = invoice(amount: 250, due: @today - 45)
    result = analysis
    item = row(result, open)
    assert_equal "insufficient_data", result[:status]
    assert_equal "overdue", item[:classification]
    assert_equal "31_60", item[:aging_bucket]
    assert_nil item[:probability_collect_30]
    assert_nil item[:probability_collect_90]
    assert_nil item[:estimated_collection_date]
    assert_nil item[:expected_uncollected]
    assert_equal "insufficient_data", item[:confidence]
    assert_equal "insufficient_data", item[:probability_label]
    assert_equal "aging_only", item[:risk_basis]
    assert_equal "high", item[:risk_level]
    assert_equal({status: "insufficient_data"}, item[:long_term_bad_debt_risk])
    assert item[:explanation_factors].all? { |factor| factor[:effect].nil? }
    customer = result[:customers].first
    assert_equal "insufficient_data", customer[:history][:status]
    assert_nil customer[:history][:on_time_ratio]
    assert_equal "250.00", result[:totals][:unscored_outstanding]
    assert_equal "0.00", result[:totals][:expected_collections_90]
  end

  test "sufficient history yields uncalibrated monotonic probabilities and factor contributions" do
    3.times { |i| paid_invoice(days_late: 5, due: @today - 200 + i * 30) }
    open = invoice(amount: 100, issued: @today - 10, due: @today + 20)
    result = analysis
    item = row(result, open)
    assert_equal "ok", result[:status]
    assert_equal "current", item[:classification]
    assert_equal false, item[:calibrated]
    assert_equal "uncalibrated_estimate", item[:probability_label]
    assert_operator item[:probability_collect_30], :<=, item[:probability_collect_60]
    assert_operator item[:probability_collect_60], :<=, item[:probability_collect_90]
    assert_operator item[:probability_collect_90], :<, 1
    assert_equal (@today + 25).iso8601, item[:estimated_collection_date], "due date plus the observed 5 days late"
    assert_equal "low", item[:confidence]
    factors = item[:explanation_factors].map { |factor| factor[:factor] }
    assert_includes factors, "on_time_ratio"
    assert_includes factors, "average_days_late"
    assert_equal "0.0000", format("%.4f", result[:customers].first[:history][:on_time_ratio])
    assert_equal "receivables-features-v1", item[:features][:version]
  end

  test "older and larger invoices score lower than recent typical ones" do
    4.times { |i| paid_invoice(days_late: 0, due: @today - 300 + i * 30) }
    recent = invoice(amount: 100, issued: @today - 20, due: @today - 5)
    big_old = invoice(amount: 800, issued: @today - 160, due: @today - 130)
    result = analysis
    assert_operator row(result, big_old)[:probability_collect_90], :<, row(result, recent)[:probability_collect_90]
    assert_equal({status: "assessed", level: row(result, big_old)[:long_term_bad_debt_risk][:level]}, row(result, big_old)[:long_term_bad_debt_risk])
    assert_equal "90_plus", row(result, big_old)[:aging_bucket]
    assert_includes row(result, big_old)[:recommended_actions].map { |action| action[:action] }, "review_write_off"
    assert row(result, big_old)[:recommended_actions].all? { |action| action[:requires_confirmation] && !action[:automated] }
  end

  test "partial payments reduce the amount due and add a positive factor" do
    4.times { |i| paid_invoice(days_late: 3, due: @today - 300 + i * 30) }
    open = invoice(amount: 300, due: @today - 10)
    open.record_payment!(amount: 100, received_on: @today - 5)
    item = row(analysis, open)
    assert_equal "200.00", item[:amount_due]
    assert_equal "100.00", item[:amount_paid]
    partial = item[:explanation_factors].find { |factor| factor[:factor] == "partial_payment" }
    assert_operator partial[:effect], :>, 0
    assert_equal "confirm_payment_schedule", item[:recommended_actions].first[:action]
  end

  test "a write-off is the only bad debt; overdue and on-hold invoices stay distinct" do
    written = invoice(amount: 70, issued: @today - 230, due: @today - 200)
    written.write_off!(on: @today - 1, reason: "Customer closed")
    held = invoice(amount: 40, due: @today - 20)
    held.update!(collection_hold_until: @today + 10, hold_reason: "dispute")
    overdue = invoice(amount: 30, due: @today - 3)
    result = analysis
    assert_equal "bad_debt", row(result, written)[:classification]
    assert_equal "realized", row(result, written)[:risk_level]
    assert_equal "0.00", row(result, written)[:amount_due]
    assert_equal "temporary_non_collection", row(result, held)[:classification]
    assert_equal "overdue", row(result, overdue)[:classification]
    assert_equal "70.00", result[:totals][:written_off]
    assert_equal "30.00", result[:totals][:overdue]
    assert_equal "40.00", result[:totals][:temporary_non_collection]
    assert_equal "70.00", result[:totals][:total_receivables]
    assert_equal "follow_up_hold", row(result, held)[:recommended_actions].first[:action]
  end

  test "as_of replays the past: later payments and write-offs are invisible" do
    record = invoice(amount: 100, issued: @today - 90, due: @today - 60)
    record.record_payment!(amount: 100, received_on: @today - 10)
    past = analysis(as_of: @today - 20)
    assert_equal "overdue", row(past, record)[:classification]
    assert_equal "100.00", row(past, record)[:amount_due]
    assert_equal "paid", row(analysis, record)[:classification]
  end

  test "another owner's invoices never appear" do
    other = create(:user)
    other_customer = Finance::ReceivableCustomer.create!(user: other, name: "Acme Synthetic")
    invoice(customer: other_customer, user: other, amount: 999)
    mine = invoice(amount: 10)
    result = analysis
    assert_equal [mine.id], result[:invoices].map { |item| item[:id] }
    assert_equal "10.00", result[:totals][:total_receivables]
    assert_equal 1, result[:customers].size
  end

  test "risk-adjusted schedule is cumulative and only counts scored invoices" do
    3.times { |i| paid_invoice(days_late: 0, due: @today - 200 + i * 30) }
    invoice(amount: 100, issued: @today - 5, due: @today + 10)
    points = analysis[:risk_adjusted_forecast][:points]
    assert_equal 91, points.size
    assert_equal "0.00", points.first[:expected_cumulative]
    values = points.map { |point| BigDecimal(point[:expected_cumulative]) }
    assert_equal values, values.sort
    assert_operator values.last, :<, 100
    assert_equal "100.00", points.last[:scheduled_face_value_cumulative]
  end

  test "an invoice in a currency without a known rate is left out and counted" do
    Finance::ReceivableInvoice.create!(user: @user, customer: @acme, amount: 50, currency: "JPY", issued_on: @today - 5, due_on: @today + 5)
    result = analysis
    assert_equal 1, result[:missing_valuations]
    assert_empty result[:invoices]
  end

  test "an invoice's row carries its own most recent prediction snapshot id, for feedback submission" do
    record = invoice(amount: 250, due: @today - 10)
    assert_nil row(analysis, record)[:prediction_snapshot_id]
    older = Finance::ReceivablePredictionSnapshot.create!(user: @user, invoice: record, customer: @acme,
      generated_at: (@today - 2).to_time, generated_on: @today - 2, outstanding_amount: record.amount, currency: "USD",
      due_on: record.due_on, features_version: "receivables-features-v1", scorer_version: "baseline-heuristic-v1",
      risk_level: "medium", risk_basis: "model", confidence: "medium")
    newer = Finance::ReceivablePredictionSnapshot.create!(user: @user, invoice: record, customer: @acme,
      generated_at: (@today - 1).to_time, generated_on: @today - 1, outstanding_amount: record.amount, currency: "USD",
      due_on: record.due_on, features_version: "receivables-features-v1", scorer_version: "baseline-heuristic-v1",
      risk_level: "medium", risk_basis: "model", confidence: "medium")
    assert_equal newer.id, row(analysis, record)[:prediction_snapshot_id]
    refute_equal older.id, row(analysis, record)[:prediction_snapshot_id]
  end

  test "a suggested payment match is surfaced for review, but a decided one is not" do
    record = invoice(amount: 100, due: @today - 5)
    transaction_record = Finance::Transaction.create!(user: @user, booked_on: @today, description: "Acme payment", amount: "100.00",
      kind: "income", source_currency: "USD", entry_origin: "manual")
    candidate = Finance::ReceivableMatchCandidate.create!(user: @user, invoice: record, ledger_transaction: transaction_record, score: "0.9")
    result = analysis
    assert_equal [candidate.id], result[:pending_payment_matches].map { |item| item[:id] }
    assert_equal "Acme Synthetic", result[:pending_payment_matches].first[:customer_name]
    candidate.reject!(decided_by: @user)
    assert_empty analysis[:pending_payment_matches]
  end

  test "the analysis carries real evaluation metrics, never fabricated" do
    assert_equal "insufficient_data", analysis[:evaluation][:by_horizon][30][:status]
  end

  test "each customer row carries real payment-behavior intelligence, from Receivables::CustomerProfile" do
    3.times { |i| paid_invoice(days_late: 10, due: @today - 300 + i * 90) }
    result = analysis
    customer_row = result[:customers].find { |item| item[:id] == @acme.id }
    expected = Finance::Receivables::CustomerProfile.for(@acme, as_of: @today)
    assert_equal expected[:recent_behavior], customer_row[:intelligence][:recent_behavior]
    assert_equal expected[:write_off_rate], customer_row[:intelligence][:write_off_rate]
    JSON.generate(result) # JSON-safe
  end
end
