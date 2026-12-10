require "test_helper"
require "timeout"

# PWA-156: a retried "record payment" (app timeout and retry, double tap, browser re-submit) recorded a second
# partial payment, a second collection event and could fulfil a promise. With a client_request_id the second call
# returns the first call's payment and writes nothing.
class Finance::ReceivablePaymentIdempotencyTest < ActiveSupport::TestCase
  KEY = "0b7a51c2-6f0e-4c58-9a44-5d1f0c1b9a10".freeze

  setup do
    @user = create(:user)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic Client")
    @invoice = new_invoice
  end

  def new_invoice(user: @user, customer: @customer, amount: "100.00")
    Finance::ReceivableInvoice.create!(user: user, customer: customer, amount: amount, currency: "USD", issued_on: Date.new(2026, 10, 1), due_on: Date.new(2026, 10, 31))
  end

  def refused(code, &block)
    assert_equal code, assert_raises(Finance::ReceivableInvoice::InvalidOperation, &block).message
  end

  test "without a client request id every call is a new payment (the behaviour the id exists to prevent)" do
    2.times { @invoice.record_payment!(amount: "10", received_on: "2026-11-01") }
    assert_equal 2, @invoice.payments.reload.size
    assert_equal BigDecimal(80), @invoice.reload.outstanding
  end

  test "a repeated client request id returns the stored payment and writes nothing" do
    first = @invoice.record_payment!(amount: "10", received_on: "2026-11-01", note: "Wire", client_request_id: KEY)
    refute first.replayed?
    assert_no_difference -> { Finance::ReceivablePayment.count }, -> { Finance::ReceivableCollectionEvent.count } do
      again = Finance::ReceivableInvoice.find(@invoice.id).record_payment!(amount: "10.00", received_on: Date.new(2026, 11, 1), client_request_id: KEY)
      assert_equal first.id, again.id
      assert again.replayed?
    end
    assert_equal BigDecimal(90), @invoice.reload.outstanding
    assert_equal %w[partial_payment_recorded], @invoice.collection_events.pluck(:kind)
    assert_equal KEY, first.reload.client_request_id
  end

  test "the retry of the payment that completed the invoice is a replay, not 'not_open'" do
    first = @invoice.record_payment!(amount: "100", received_on: "2026-11-01", client_request_id: KEY)
    assert_equal "paid", @invoice.reload.status
    again = @invoice.record_payment!(amount: "100", received_on: "2026-11-01", client_request_id: KEY)
    assert_equal first.id, again.id
    assert_equal 1, @invoice.payments.reload.size
    assert_equal %w[full_payment_recorded], @invoice.collection_events.pluck(:kind)
    refused("not_open") { @invoice.record_payment!(amount: "1", received_on: "2026-11-01", client_request_id: "another-key-0001") }
  end

  test "a replay does not fulfil a promise a second time" do
    @invoice.record_payment_promise!(on: @user.finance_today + 5, amount: "40")
    2.times { @invoice.record_payment!(amount: "40", received_on: @user.finance_today, client_request_id: KEY) }
    assert_equal %w[payment_promise_recorded partial_payment_recorded payment_promise_fulfilled], @invoice.collection_events.order(:id).pluck(:kind)
  end

  test "the same id with another amount, date or ledger transaction is refused as a reused key" do
    @invoice.record_payment!(amount: "10", received_on: "2026-11-01", client_request_id: KEY)
    refused("client_request_id_reused") { @invoice.record_payment!(amount: "20", received_on: "2026-11-01", client_request_id: KEY) }
    refused("client_request_id_reused") { @invoice.record_payment!(amount: "10", received_on: "2026-11-02", client_request_id: KEY) }
    transaction = Finance::Transaction.create!(user: @user, booked_on: Date.new(2026, 11, 1), description: "Synthetic Client", amount: "10.00",
      kind: "income", source_currency: "USD", entry_origin: "manual")
    refused("client_request_id_reused") { @invoice.record_payment!(amount: "10", received_on: "2026-11-01", ledger_transaction_id: transaction.id, client_request_id: KEY) }
    assert_equal 1, @invoice.payments.reload.size
    assert_equal BigDecimal(90), @invoice.reload.outstanding
  end

  test "the id is scoped to one invoice of one person" do
    other_invoice = new_invoice
    stranger = create(:user)
    strangers_invoice = new_invoice(user: stranger, customer: Finance::ReceivableCustomer.create!(user: stranger, name: "Other Tenant"))
    payments = [@invoice, other_invoice, strangers_invoice].map { |invoice| invoice.record_payment!(amount: "10", received_on: "2026-11-01", client_request_id: KEY) }
    assert_equal 3, payments.map(&:id).uniq.size
    assert payments.none?(&:replayed?)
  end

  test "a malformed id is refused before anything is written" do
    ["short", "has spaces in it", "x" * 65, "-leading-dash", "semi;colon;key", 12_345_678].each do |bad|
      refused("invalid_client_request_id") { @invoice.record_payment!(amount: "10", received_on: "2026-11-01", client_request_id: bad) }
    end
    assert_empty @invoice.payments.reload
    assert @invoice.record_payment!(amount: "10", received_on: "2026-11-01", client_request_id: "A1.b_2:c-3").persisted?
    assert @invoice.record_payment!(amount: "10", received_on: "2026-11-01", client_request_id: "x" * 64).persisted?
    assert @invoice.record_payment!(amount: "10", received_on: "2026-11-01", client_request_id: "").persisted?, "blank means no id"
  end

  test "the database refuses a second payment with the same id on the same invoice, whatever the code does" do
    @invoice.record_payment!(amount: "10", received_on: "2026-11-01", client_request_id: KEY)
    duplicate = Finance::ReceivablePayment.new(user: @user, invoice: @invoice, amount: "10", received_on: Date.new(2026, 11, 1), client_request_id: KEY)
    assert_raises(ActiveRecord::RecordNotUnique) { Finance::ReceivablePayment.transaction(requires_new: true) { duplicate.save!(validate: false) } }
    assert Finance::ReceivablePayment.create!(user: @user, invoice: @invoice, amount: "10", received_on: Date.new(2026, 11, 1)).persisted?, "rows without an id are not constrained"
    assert Finance::ReceivablePayment.create!(user: @user, invoice: @invoice, amount: "10", received_on: Date.new(2026, 11, 1)).persisted?
  end

  test "a reversed payment frees its id" do
    transaction = Finance::Transaction.create!(user: @user, booked_on: Date.new(2026, 11, 5), description: "Synthetic Client", amount: "100.00",
      kind: "income", source_currency: "USD", entry_origin: "manual")
    first = @invoice.record_payment!(amount: "100", received_on: "2026-11-05", ledger_transaction_id: transaction.id, client_request_id: KEY)
    candidate = Finance::ReceivableMatchCandidate.create!(user: @user, ledger_transaction: transaction, invoice: @invoice, score: "0.9",
      status: "confirmed", resulting_payment: first, decided_by: @user, decided_at: Time.current)
    candidate.reverse!(decided_by: @user)
    again = @invoice.reload.record_payment!(amount: "100", received_on: "2026-11-05", client_request_id: KEY)
    refute again.replayed?
    refute_equal first.id, again.id
  end
end

# Two connections send the same request at the same moment: the invoice row lock lets one record the payment and
# the other finds it.
class Finance::ReceivablePaymentIdempotencyConcurrencyTest < ActiveSupport::TestCase
  self.use_transactional_tests = false

  test "two simultaneous requests with one client request id record one payment" do
    user = create(:user)
    customer = Finance::ReceivableCustomer.create!(user: user, name: "Race Client")
    invoice = Finance::ReceivableInvoice.create!(user: user, customer: customer, amount: "100.00", currency: "USD", issued_on: Date.new(2026, 10, 1), due_on: Date.new(2026, 10, 31))
    ready = Queue.new
    start = Queue.new
    workers = 2.times.map do
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          mine = Finance::ReceivableInvoice.find(invoice.id)
          ready << true
          start.pop
          payment = mine.record_payment!(amount: "10", received_on: "2026-11-01", client_request_id: "race-key-000001")
          [payment.id, payment.replayed?]
        end
      end
    end
    outcomes = Timeout.timeout(60) do
      2.times { ready.pop }
      2.times { start << true }
      workers.map(&:value)
    end
    assert_equal 1, outcomes.map(&:first).uniq.size, outcomes.inspect
    assert_equal 1, outcomes.count { |_, replayed| replayed }, "exactly one of the two is the replay: #{outcomes.inspect}"
    assert_equal 1, Finance::ReceivablePayment.where(invoice_id: invoice.id).count
    assert_equal 1, Finance::ReceivableCollectionEvent.where(invoice_id: invoice.id).count
    assert_equal BigDecimal(90), invoice.reload.outstanding
  ensure
    workers&.each { |worker| worker.kill.join if worker.alive? }
    if user
      Finance::ReceivableCollectionEvent.where(user_id: user.id).delete_all
      Finance::ReceivablePayment.where(user_id: user.id).delete_all
      Finance::ReceivableInvoice.where(user_id: user.id).delete_all
      Finance::ReceivableCustomer.where(user_id: user.id).delete_all
      user.destroy
    end
  end
end
