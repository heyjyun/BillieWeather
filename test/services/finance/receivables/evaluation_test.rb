require "test_helper"

class FinanceReceivablesEvaluationTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @today = Date.new(2026, 11, 30)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
    @generated_on = @today - 95 # mature for every horizon (30/60/90) relative to @today
  end

  def snapshot_for(invoice, probability: "0.6", expected_payment_on: nil, generated_on: @generated_on)
    Finance::ReceivablePredictionSnapshot.create!(user: @user, invoice: invoice, customer: @customer,
      generated_at: generated_on.to_time, generated_on: generated_on, outstanding_amount: invoice.amount, currency: "USD",
      due_on: invoice.due_on, features_version: "receivables-features-v1", scorer_version: "baseline-heuristic-v1",
      probability_30: probability, probability_60: probability, probability_90: probability,
      expected_payment_on: expected_payment_on, risk_level: "medium", risk_basis: "model", confidence: "medium")
  end

  def invoice(amount: "100.00") = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: amount, currency: "USD",
    issued_on: @generated_on - 30, due_on: @generated_on - 5)

  def evaluation(as_of: @today) = Finance::Receivables::Evaluation.for(@user, as_of: as_of)

  # 13 snapshots, generated 95 days before @today: 7 invoices paid in full 10 days after the
  # snapshot (collected within every horizon), 3 paid 45 days after (collected within 60/90 only),
  # 2 never paid, 1 written off 50 days after. Every snapshot predicts probability 0.6.
  def build_cohort
    7.times do
      record = invoice
      record.record_payment!(amount: record.amount, received_on: @generated_on + 10)
      snapshot_for(record, expected_payment_on: @generated_on + 15)
    end
    3.times do
      record = invoice
      record.record_payment!(amount: record.amount, received_on: @generated_on + 45)
      snapshot_for(record, expected_payment_on: @generated_on + 40)
    end
    2.times { snapshot_for(invoice) }
    written_off = invoice
    written_off.write_off!(on: @generated_on + 50, reason: "Uncollectable")
    snapshot_for(written_off)
  end

  # Audit confirmation (item 5): a snapshot that hasn't reached a horizon's maturity date yet (not
  # enough calendar time has passed since it was generated to know the real outcome) must be
  # excluded from that horizon's evaluation entirely -- never scored against a provisional or
  # future-looking guess at the outcome. Already correct; this pins it with a regression test.
  test "an immature snapshot (not yet old enough for this horizon) never counts toward that horizon's evaluation" do
    recent_generated_on = @today - 20 # mature for nothing: even the 30-day horizon needs generated_on <= @today - 30
    10.times do
      record = invoice
      record.record_payment!(amount: record.amount, received_on: recent_generated_on + 5)
      Finance::ReceivablePredictionSnapshot.create!(user: @user, invoice: record, customer: @customer,
        generated_at: recent_generated_on.to_time, generated_on: recent_generated_on, outstanding_amount: record.amount, currency: "USD",
        due_on: record.due_on, features_version: "receivables-features-v1", scorer_version: "baseline-heuristic-v1",
        probability_30: "0.6", probability_60: "0.6", probability_90: "0.6", risk_level: "medium", risk_basis: "model", confidence: "medium")
    end
    result = evaluation
    assert_equal "insufficient_data", result[:by_horizon][30][:status]
    assert_equal 0, result[:by_horizon][30][:sample_size]
  end

  test "with too few mature snapshots, every horizon reports insufficient_data" do
    3.times { snapshot_for(invoice) }
    result = evaluation
    assert_equal "insufficient_data", result[:by_horizon][30][:status]
    assert_equal 3, result[:by_horizon][30][:sample_size]
  end

  test "prediction coverage counts scored vs all generated snapshots" do
    build_cohort
    aging_only = Finance::ReceivablePredictionSnapshot.create!(user: @user, invoice: invoice, customer: @customer,
      generated_at: @generated_on.to_time, generated_on: @generated_on, outstanding_amount: "50.00", currency: "USD",
      due_on: @today, features_version: "receivables-features-v1", scorer_version: "aging_only",
      risk_level: "high", risk_basis: "aging_only", confidence: "insufficient_data")
    result = evaluation
    assert_equal 14, result[:generated_predictions]
    assert_equal 13, result[:scored_predictions]
    assert_in_delta(13.0 / 14, result[:prediction_coverage], 0.001)
    refute_nil aging_only
  end

  test "observed collection rate and Brier score reflect what actually happened, by horizon" do
    build_cohort
    result = evaluation
    h30, h60, h90 = result[:by_horizon].values_at(30, 60, 90)
    assert_equal 13, h30[:sample_size]
    assert_equal "ok", h30[:status]
    assert_in_delta(7.0 / 13, h30[:observed_collection_rate], 0.001)
    assert_in_delta(10.0 / 13, h60[:observed_collection_rate], 0.001)
    assert_in_delta(10.0 / 13, h90[:observed_collection_rate], 0.001)
    assert_in_delta(0.6, h30[:predicted_collection_rate], 0.001)
    assert_in_delta(0.2523, h30[:brier_score], 0.001)
    assert_in_delta(0.2062, h60[:brier_score], 0.001)
  end

  test "realized loss only counts invoices actually written off within the horizon" do
    build_cohort
    result = evaluation
    assert_equal "0.00", result[:by_horizon][30][:realized_loss]
    assert_equal "100.00", result[:by_horizon][60][:realized_loss]
    assert_equal "100.00", result[:by_horizon][90][:realized_loss]
  end

  test "payment-date error is the mean absolute error, in days, among invoices that actually settled" do
    build_cohort
    result = evaluation
    assert_equal "ok", result[:payment_date_error][:status]
    assert_equal 10, result[:payment_date_error][:sample_size]
    assert_in_delta(5.0, result[:payment_date_error][:mean_absolute_error_days], 0.01)
  end

  test "an invoice evaluation never uses the invoice's current (possibly corrected) amount" do
    10.times do
      record = invoice(amount: "100.00")
      snapshot_for(record)
      record.record_payment!(amount: "100.00", received_on: @generated_on + 5)
      # Correcting the invoice's amount after the fact (a credit note) must not retroactively change
      # whether this snapshot's own frozen outstanding_amount was already met.
      record.update_columns(amount: "500.00")
    end
    result = evaluation
    assert_equal 10, result[:by_horizon][30][:sample_size]
    assert_equal 1.0, result[:by_horizon][30][:observed_collection_rate]
  end

  # Audit fix (item 6): the daily sweep persists one snapshot per open invoice per day, so an
  # invoice open for a long time accumulates many highly correlated snapshots of essentially the
  # same prediction. Before this fix, every one of those daily repeats was counted as an
  # independent sample, so 10 invoices snapshotted daily for 20 days (200 snapshot rows) would have
  # reported sample_size 200, not 10 -- silently inflating N and making the model look far more
  # tested than it is.
  test "repeated daily snapshots of the same invoice are not counted as independent samples" do
    10.times do
      record = invoice(amount: "100.00")
      record.record_payment!(amount: "100.00", received_on: @generated_on + 5)
      # 20 daily snapshots for the SAME invoice/outcome, as the daily sweep would actually produce.
      20.times { |day| snapshot_for(record, probability: "0.6", expected_payment_on: @generated_on + day + 15, generated_on: @generated_on - 20 + day) }
    end
    result = evaluation
    assert_equal 10, result[:by_horizon][30][:sample_size], "10 invoices, not 10 * 20 = 200 snapshot rows"
  end

  # Audit fix (item 8): each snapshot carries its own invoice's currency (outstanding_amount is
  # frozen in that currency), which can differ between invoices. Before this fix, money totals
  # summed raw decimal amounts across currencies as though they were all the same currency.
  test "money totals convert every snapshot to one reporting currency instead of summing raw mixed-currency amounts" do
    Finance::Fx::Store.new.save(
      Finance::Fx::Snapshot.new(base: "USD", effective_on: @generated_on, rates: {"USD" => "1", "EUR" => "0.5"},
        provider: "Test", fetched_at: Time.current.iso8601),
      synchronized_at: Time.current
    )
    10.times do
      record = invoice(amount: "100.00")
      record.record_payment!(amount: "100.00", received_on: @generated_on + 5)
      snapshot_for(record, probability: "1.0")
    end
    eur_invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "100.00", currency: "EUR",
      issued_on: @generated_on - 30, due_on: @generated_on - 5)
    eur_invoice.record_payment!(amount: "100.00", received_on: @generated_on + 5)
    Finance::ReceivablePredictionSnapshot.create!(user: @user, invoice: eur_invoice, customer: @customer,
      generated_at: @generated_on.to_time, generated_on: @generated_on, outstanding_amount: eur_invoice.amount, currency: "EUR",
      due_on: eur_invoice.due_on, features_version: "receivables-features-v1", scorer_version: "baseline-heuristic-v1",
      probability_30: "1.0", probability_60: "1.0", probability_90: "1.0", risk_level: "low", risk_basis: "model", confidence: "medium")
    result = evaluation
    h30 = result[:by_horizon][30]
    assert_equal 11, h30[:sample_size]
    # 10 x 100 USD + (100 EUR -> 200 USD at rate 0.5 EUR per USD) collected in full = 1200.00, not the raw 1100.00
    assert_equal "1200.00", h30[:actual_collection_amount]
    assert_equal "USD", h30[:currency]
    assert_equal 0, h30[:missing_valuations]
  end
end
