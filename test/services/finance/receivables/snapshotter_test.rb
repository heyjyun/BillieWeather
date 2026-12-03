require "test_helper"

class FinanceReceivablesSnapshotterTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, currency: "USD")
    @today = Date.new(2026, 11, 30)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
  end

  def invoice(amount: 100, issued: @today - 60, due: @today - 30)
    Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: amount, currency: "USD", issued_on: issued, due_on: due)
  end

  def paid_invoice(days_late:, due: @today - 120)
    record = invoice(due: due, issued: due - 30)
    record.record_payment!(amount: record.amount, received_on: due + days_late)
    record
  end

  def sweep(as_of: @today) = Finance::Receivables::Snapshotter.sweep!(@user, as_of: as_of)

  test "a scored invoice gets a persisted snapshot with probabilities and evidence" do
    3.times { paid_invoice(days_late: 1) }
    open = invoice(amount: 250, due: @today - 10)
    snapshots = sweep
    snapshot = snapshots.find { |record| record.invoice_id == open.id }
    refute_nil snapshot
    assert_equal @today, snapshot.generated_on
    assert_equal "USD", snapshot.currency
    assert_equal "model", snapshot.risk_basis
    assert_equal "baseline-heuristic-v1", snapshot.scorer_version
    assert_in_delta open.outstanding(@today).to_f, snapshot.outstanding_amount.to_f, 0.01
    refute_nil snapshot.probability_30
    refute_nil snapshot.expected_collection_amount
    assert snapshot.evidence["contributions"].any?
  end

  test "sweeping twice on the same day does not create a second snapshot" do
    3.times { paid_invoice(days_late: 1) }
    open = invoice
    first = sweep
    second = sweep
    assert_equal first.map(&:id).sort, second.map(&:id).sort
    assert_equal 1, open.reload.prediction_snapshots.count
  end

  test "snapshot_for targets a single invoice" do
    3.times { paid_invoice(days_late: 1) }
    open = invoice
    other_open = invoice(amount: 50)
    snapshotter = Finance::Receivables::Snapshotter.new(user: @user, as_of: @today)
    snapshot = snapshotter.snapshot_for(open)
    assert_equal open.id, snapshot.invoice_id
    assert_equal 0, other_open.reload.prediction_snapshots.count
  end

  test "an invoice with insufficient customer history still gets an aging-only snapshot, not skipped" do
    open = invoice(amount: 250, due: @today - 45)
    snapshots = sweep
    snapshot = snapshots.find { |record| record.invoice_id == open.id }
    refute_nil snapshot
    assert_equal "aging_only", snapshot.risk_basis
    assert_equal "insufficient_data", snapshot.confidence
    assert_nil snapshot.probability_30
    assert_nil snapshot.expected_collection_amount
    refute snapshot.calibrated
  end

  test "a closed invoice is never snapshotted" do
    closed = invoice
    closed.record_payment!(amount: closed.amount, received_on: @today)
    sweep
    assert_equal 0, closed.reload.prediction_snapshots.count
  end
end
