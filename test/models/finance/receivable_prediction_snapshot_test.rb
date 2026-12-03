require "test_helper"

class FinanceReceivablePredictionSnapshotTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic Client")
    @invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "100.00", currency: "USD",
      issued_on: Date.new(2026, 10, 1), due_on: Date.new(2026, 10, 31))
  end

  def build_snapshot(**overrides)
    Finance::ReceivablePredictionSnapshot.new({
      user: @user, invoice: @invoice, customer: @customer,
      generated_at: Time.utc(2026, 11, 5, 9, 0), generated_on: Date.new(2026, 11, 5),
      outstanding_amount: @invoice.outstanding, currency: "USD", due_on: @invoice.due_on,
      features_version: "receivables-features-v1", features: {"days_overdue" => 5},
      scorer_version: "baseline-heuristic-v1", probability_30: "0.4", probability_60: "0.7", probability_90: "0.85",
      risk_level: "medium", risk_basis: "model", confidence: "medium", evidence: {"contributions" => []}
    }.merge(overrides))
  end

  test "a valid snapshot can be created and is immutable once persisted" do
    snapshot = build_snapshot
    assert snapshot.save
    assert_raises(ActiveRecord::ReadOnlyRecord) { snapshot.update(risk_level: "high") }
    assert_equal "medium", snapshot.reload.risk_level
  end

  test "a second snapshot for the same invoice on the same day is rejected" do
    build_snapshot.save!
    duplicate = build_snapshot(generated_at: Time.utc(2026, 11, 5, 17, 0))
    assert_raises(ActiveRecord::RecordNotUnique) { duplicate.save!(validate: false) }
  end

  test "a snapshot the next day is allowed and both remain" do
    build_snapshot.save!
    build_snapshot(generated_at: Time.utc(2026, 11, 6, 9, 0), generated_on: Date.new(2026, 11, 6)).save!
    assert_equal 2, @invoice.prediction_snapshots.count
  end

  test "risk level, risk basis, confidence and probabilities are constrained" do
    refute build_snapshot(risk_level: "critical").valid?
    refute build_snapshot(risk_basis: "guess").valid?
    refute build_snapshot(confidence: "certain").valid?
    refute build_snapshot(probability_30: "1.5").valid?
    refute build_snapshot(probability_30: "-0.1").valid?
  end

  test "cannot reference another owner's invoice or customer" do
    other = create(:user)
    snapshot = build_snapshot(user: other)
    refute snapshot.valid?
  end

  test "mature_for? compares generated_on plus the horizon against as_of" do
    snapshot = build_snapshot
    snapshot.save!
    refute snapshot.mature_for?(90, as_of: Date.new(2026, 12, 1))
    assert snapshot.mature_for?(30, as_of: Date.new(2026, 12, 6))
  end

  test "probability_for returns the right horizon" do
    snapshot = build_snapshot
    assert_equal BigDecimal("0.4"), snapshot.probability_for(30)
    assert_equal BigDecimal("0.85"), snapshot.probability_for(90)
    assert_nil snapshot.probability_for(45)
  end
end
