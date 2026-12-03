require "test_helper"

class FinanceReceivableMatchCandidateTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic Client")
    @invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "100.00", currency: "USD",
      issued_on: Date.new(2026, 10, 1), due_on: Date.new(2026, 10, 31))
    @transaction = Finance::Transaction.create!(user: @user, booked_on: Date.new(2026, 11, 5), description: "Synthetic Client payment",
      amount: "100.00", kind: "income", source_currency: "USD", entry_origin: "manual")
    @candidate = Finance::ReceivableMatchCandidate.create!(user: @user, ledger_transaction: @transaction, invoice: @invoice, score: "0.92",
      evidence: {"amount_match" => true})
  end

  test "confirming a candidate records a payment and links it back" do
    payment = @candidate.confirm!(decided_by: @user)
    @candidate.reload
    assert_equal "confirmed", @candidate.status
    assert_equal payment.id, @candidate.resulting_payment_id
    assert_equal @user.id, @candidate.decided_by_id
    assert_equal "paid", @invoice.reload.status
    assert_equal ["payment_match_confirmed"], @invoice.collection_events.where(kind: "payment_match_confirmed").pluck(:kind)
  end

  test "rejecting a candidate leaves it as a negative example, never deleted" do
    @candidate.reject!(decided_by: @user)
    @candidate.reload
    assert_equal "rejected", @candidate.status
    assert_equal 1, Finance::ReceivableMatchCandidate.where(id: @candidate.id).count
    assert_equal 0, @invoice.payments.count
  end

  test "deferring, then confirming later, still works" do
    @candidate.defer!
    assert_equal "reviewed_later", @candidate.reload.status
    @candidate.confirm!(decided_by: @user)
    assert_equal "confirmed", @candidate.reload.status
  end

  test "a confirmed match can be reversed, undoing the payment" do
    @candidate.confirm!(decided_by: @user)
    @candidate.reverse!(decided_by: @user)
    @candidate.reload
    assert_equal "reversed", @candidate.status
    assert_nil @candidate.resulting_payment_id
    assert_equal "open", @invoice.reload.status
    assert_equal 0, @invoice.payments.count
  end

  test "a candidate already confirmed cannot be confirmed again" do
    @candidate.confirm!(decided_by: @user)
    assert_raises(Finance::ReceivableMatchCandidate::InvalidOperation) { @candidate.confirm!(decided_by: @user) }
  end

  test "only one candidate row per transaction/invoice pair" do
    duplicate = Finance::ReceivableMatchCandidate.new(user: @user, ledger_transaction: @transaction, invoice: @invoice, score: "0.5")
    assert_raises(ActiveRecord::RecordNotUnique) { duplicate.save!(validate: false) }
  end

  test "score must be a probability-like value" do
    refute Finance::ReceivableMatchCandidate.new(user: @user, ledger_transaction: @transaction, invoice: @invoice, score: "1.1").valid?
  end

  test "cannot reference another owner's transaction or invoice" do
    other = create(:user)
    refute Finance::ReceivableMatchCandidate.new(user: other, ledger_transaction: @transaction, invoice: @invoice, score: "0.5").valid?
  end
end
