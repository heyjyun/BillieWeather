require "test_helper"

# The receivable invoice state model (docs/architecture/receivables-risk.md, "Invoice lifecycle"): every operation
# from every state either succeeds and keeps the money invariants, or is refused and changes nothing.
#
#   open:        amount == payments + outstanding, outstanding > 0, no paid_on, no write-off
#   paid:        amount == payments, outstanding == 0, paid_on == the last payment date, no hold, no promise
#   written_off: amount == payments + written_off_amount, outstanding == 0, no hold, no promise
class Finance::ReceivableLifecycleTest < ActiveSupport::TestCase
  STATES = %i[open_unpaid open_partial paid written_off].freeze

  # operation => {state => expected status afterwards, or the refusal code as a String}
  TRANSITIONS = {
    partial_payment: {open_unpaid: :open, open_partial: :open, paid: "not_open", written_off: "not_open"},
    completing_payment: {open_unpaid: :paid, open_partial: :paid, paid: "not_open", written_off: "not_open"},
    overpayment: {open_unpaid: "invalid_amount", open_partial: "invalid_amount", paid: "not_open", written_off: "not_open"},
    payment_before_issue: {open_unpaid: "before_issue", open_partial: "before_issue", paid: "not_open", written_off: "not_open"},
    write_off: {open_unpaid: :written_off, open_partial: :written_off, paid: "not_open", written_off: "not_open"},
    promise: {open_unpaid: :open, open_partial: :open, paid: "not_open", written_off: "not_open"},
    promise_missed_without_promise: {open_unpaid: "no_active_promise", open_partial: "no_active_promise", paid: "no_active_promise", written_off: "no_active_promise"},
    hold: {open_unpaid: :open, open_partial: :open, paid: "not_open", written_off: "not_open"},
    release_hold_without_hold: {open_unpaid: "no_active_hold", open_partial: "no_active_hold", paid: "no_active_hold", written_off: "no_active_hold"},
    raise_amount: {open_unpaid: :open, open_partial: :open, paid: :open, written_off: "invalid"},
    lower_amount_to_paid: {open_unpaid: "invalid", open_partial: :paid, paid: :paid, written_off: "invalid"},
    lower_amount_below_paid: {open_unpaid: "invalid", open_partial: "invalid", paid: "invalid", written_off: "invalid"},
    change_currency: {open_unpaid: :open, open_partial: "invalid", paid: "invalid", written_off: "invalid"}
  }.freeze

  EVENTS = {partial_payment: %w[partial_payment_recorded], completing_payment: %w[full_payment_recorded], write_off: %w[invoice_written_off],
            promise: %w[payment_promise_recorded], hold: %w[invoice_disputed]}.freeze

  setup do
    @user = create(:user)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic Client")
    @today = @user.finance_today
  end

  def invoice_in(state)
    invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "100.00", currency: "USD", issued_on: @today - 60, due_on: @today - 30)
    case state
    when :open_partial then invoice.record_payment!(amount: "30", received_on: @today - 20)
    when :paid
      invoice.record_payment!(amount: "30", received_on: @today - 20)
      invoice.record_payment!(amount: "70", received_on: @today - 10)
    when :written_off
      invoice.record_payment!(amount: "30", received_on: @today - 20)
      invoice.write_off!(on: @today - 5, reason: "Gone")
    end
    Finance::ReceivableInvoice.find(invoice.id)
  end

  # An edit as Finance::ReceivableInvoicesController#update makes it: save, then settle the status.
  def edit(invoice, attributes)
    Finance::ReceivableInvoice.transaction do
      raise Finance::ReceivableInvoice::InvalidOperation, "invalid" unless invoice.update(attributes)
      invoice.refresh_status!
    end
  end

  def apply(operation, invoice)
    paid = invoice.paid_amount
    case operation
    when :partial_payment then invoice.record_payment!(amount: "10", received_on: @today - 1)
    when :completing_payment then invoice.record_payment!(amount: invoice.open? ? invoice.outstanding : "10", received_on: @today - 1)
    when :overpayment then invoice.record_payment!(amount: invoice.outstanding + BigDecimal("0.01"), received_on: @today - 1)
    when :payment_before_issue then invoice.record_payment!(amount: "10", received_on: invoice.issued_on - 1)
    when :write_off then invoice.write_off!(on: @today, reason: "Uncollectable")
    when :promise then invoice.record_payment_promise!(on: @today + 7, amount: "20")
    when :promise_missed_without_promise then invoice.payment_promise_missed!
    when :hold then invoice.place_on_hold!(reason: "dispute", until_date: @today + 30)
    when :release_hold_without_hold then invoice.release_hold!
    when :raise_amount then edit(invoice, amount: invoice.amount + 50)
    when :lower_amount_to_paid then edit(invoice, amount: paid)
    when :lower_amount_below_paid then edit(invoice, amount: paid - 1)
    when :change_currency then edit(invoice, currency: "EUR")
    end
  end

  def snapshot(invoice)
    invoice = Finance::ReceivableInvoice.find(invoice.id)
    [invoice.attributes.except("updated_at"), invoice.payments.map { |payment| payment.attributes.except("updated_at") }, invoice.collection_events.order(:id).pluck(:id, :kind)]
  end

  def assert_invariants(invoice, context)
    invoice = Finance::ReceivableInvoice.find(invoice.id)
    paid = Finance::ReceivablePayment.where(invoice_id: invoice.id).sum(:amount)
    assert_equal paid, invoice.paid_amount, context
    assert_equal invoice.promised_payment_on.nil?, invoice.promise_recorded_on.nil?, context
    case invoice.status
    when "open"
      assert_operator invoice.outstanding, :>, 0, context
      assert_equal invoice.amount, paid + invoice.outstanding, context
      assert_nil invoice.paid_on, context
      assert_nil invoice.written_off_on, context
      assert_nil invoice.written_off_amount, context
    when "paid"
      assert_equal invoice.amount, paid, context
      assert_equal BigDecimal(0), invoice.outstanding, context
      assert_equal invoice.payments.map(&:received_on).max, invoice.paid_on, context
      assert_nil invoice.written_off_amount, context
      assert_nil invoice.collection_hold_until, context
      assert_nil invoice.promised_payment_on, context
      assert_equal "none", invoice.promise_status, context
    when "written_off"
      assert_equal BigDecimal(0), invoice.outstanding, context
      assert_equal invoice.amount, paid + invoice.written_off_amount, context
      assert_operator invoice.written_off_amount, :>, 0, context
      assert invoice.written_off_on, context
      assert_nil invoice.paid_on, context
      assert_nil invoice.collection_hold_until, context
      assert_nil invoice.promised_payment_on, context
    else
      flunk "unknown status #{invoice.status} (#{context})"
    end
    invoice
  end

  test "every operation from every state either keeps the invariants or is refused and changes nothing" do
    assert_equal Finance::ReceivableInvoice::STATUSES.sort, TRANSITIONS.values.flat_map(&:values).grep(Symbol).uniq.map(&:to_s).sort, "the table reaches every status"
    TRANSITIONS.each do |operation, by_state|
      assert_equal STATES, by_state.keys, operation
      by_state.each do |state, expected|
        context = "#{operation} from #{state}"
        invoice = assert_invariants(invoice_in(state), "#{context} (before)")
        before = snapshot(invoice)
        if expected.is_a?(String)
          error = assert_raises(Finance::ReceivableInvoice::InvalidOperation, context) { apply(operation, invoice) }
          assert_equal expected, error.message, context
          assert_equal before, snapshot(invoice), "#{context}: a refused operation changes nothing"
        else
          apply(operation, invoice)
          after = assert_invariants(invoice, context)
          assert_equal expected.to_s, after.status, context
          # New events by id: a kind already on the timeline (a second partial payment) must still count.
          assert_equal Array(EVENTS[operation]), after.collection_events.where.not(id: before.last.map(&:first)).order(:id).pluck(:kind), context
        end
      end
    end
  end

  test "payments move outstanding by exactly their amount, and the completing one sets paid_on" do
    invoice = invoice_in(:open_unpaid)
    invoice.record_payment!(amount: "33.33", received_on: @today - 3)
    assert_equal BigDecimal("66.67"), invoice.reload.outstanding
    invoice.record_payment!(amount: "66.67", received_on: @today - 2)
    assert_invariants(invoice, "two payments")
    assert_equal @today - 2, invoice.reload.paid_on
    assert_equal %w[partial_payment_recorded full_payment_recorded], invoice.collection_events.order(:id).pluck(:kind)
  end

  test "a promise is kept open by a smaller payment, fulfilled by enough, missed by the sweep, cleared by a write-off" do
    invoice = invoice_in(:open_unpaid)
    invoice.record_payment_promise!(on: @today + 3, amount: "50")
    invoice.record_payment!(amount: "20", received_on: @today)
    assert_equal "partially_fulfilled", invoice.reload.promise_status
    invoice.record_payment!(amount: "30", received_on: @today)
    assert_equal "none", invoice.reload.promise_status
    assert_equal 1, invoice.collection_events.where(kind: "payment_promise_fulfilled").count
    assert_invariants(invoice, "promise fulfilled")

    missed = invoice_in(:open_unpaid)
    missed.record_payment_promise!(on: @today + 1)
    assert_equal 0, Finance::ReceivableInvoice.sweep_missed_promises!(@user, as_of: @today + 1), "not before the day has passed"
    assert_equal 1, Finance::ReceivableInvoice.sweep_missed_promises!(@user, as_of: @today + 2)
    assert_equal 0, Finance::ReceivableInvoice.sweep_missed_promises!(@user, as_of: @today + 2)
    assert_equal %w[payment_promise_recorded payment_promise_missed], missed.collection_events.order(:id).pluck(:kind)
    assert_invariants(missed, "promise missed")

    written = invoice_in(:open_partial)
    written.record_payment_promise!(on: @today + 3, amount: "50")
    written.place_on_hold!(reason: "payment_plan", until_date: @today + 30)
    written.write_off!(on: @today)
    assert_invariants(written, "write-off with promise and hold")
  end

  # At 8948051d the promise stayed active ("unresolved") on a paid invoice for good: the completing payment was
  # dated before the promise was recorded, so it did not count toward it, and the sweep only reads open invoices.
  test "an invoice that becomes paid has no promise left, whatever the payment date" do
    invoice = invoice_in(:open_unpaid)
    invoice.record_payment_promise!(on: @today + 5, amount: "50")
    invoice.record_payment!(amount: "100", received_on: @today - 3)
    invoice = assert_invariants(invoice, "backdated completing payment")
    assert_equal "paid", invoice.status
    assert_equal %w[payment_promise_recorded full_payment_recorded payment_promise_fulfilled], invoice.collection_events.order(:id).pluck(:kind)
    assert_equal 0, Finance::ReceivableInvoice.sweep_missed_promises!(@user, as_of: @today + 30)
  end

  test "a second 'promise missed' on a stale copy is refused, not a crash" do
    invoice = invoice_in(:open_unpaid)
    invoice.record_payment_promise!(on: @today + 5)
    stale = Finance::ReceivableInvoice.find(invoice.id)
    invoice.payment_promise_missed!
    assert_equal "no_active_promise", assert_raises(Finance::ReceivableInvoice::InvalidOperation) { stale.payment_promise_missed! }.message
    assert_equal 1, invoice.collection_events.where(kind: "payment_promise_missed").count
  end

  # At 8948051d: raising the amount of a written-off invoice left 100 of it neither paid, owed nor written off,
  # and lowering it below the write-off was a database check violation (HTTP 500).
  test "the amount and currency of a written-off invoice are final" do
    invoice = invoice_in(:written_off)
    refute invoice.update(amount: "200")
    refute invoice.reload.update(amount: "50")
    refute invoice.reload.update(currency: "EUR")
    assert invoice.reload.update(note: "Still editable", number: "INV-9")
    assert_invariants(invoice, "written-off edits")
  end

  def matched_payment(invoice, amount)
    transaction = Finance::Transaction.create!(user: @user, booked_on: @today - 2, description: "Synthetic Client", amount: amount, kind: "income",
      source_currency: "USD", entry_origin: "manual")
    candidate = Finance::ReceivableMatchCandidate.create!(user: @user, ledger_transaction: transaction, invoice: invoice, score: "0.9")
    candidate.confirm!(decided_by: @user)
    candidate
  end

  test "reversing a matched payment restores what is owed: open stays open, paid reopens" do
    invoice = invoice_in(:open_partial)
    candidate = matched_payment(invoice, "20.00")
    assert_equal BigDecimal(50), invoice.reload.outstanding
    candidate.reverse!(decided_by: @user)
    assert_equal BigDecimal(70), assert_invariants(invoice, "reverse on open").outstanding

    paid = invoice_in(:open_partial)
    candidate = matched_payment(paid, "70.00")
    assert_equal "paid", paid.reload.status
    candidate.reverse!(decided_by: @user)
    reopened = assert_invariants(paid, "reverse on paid")
    assert_equal "open", reopened.status
    assert_equal BigDecimal(70), reopened.outstanding
    assert_equal %w[partial_payment_recorded full_payment_recorded payment_match_confirmed payment_reversed], reopened.collection_events.order(:id).pluck(:kind)
    assert_equal BigDecimal(70), reopened.record_payment!(amount: "70", received_on: @today).amount, "and it can be paid again"
  end

  # At 8948051d the payment was deleted and written_off_amount stayed: amount 100, paid 0, written off 50.
  test "reversing a matched payment on a written-off invoice moves the amount into the write-off" do
    invoice = invoice_in(:open_partial)
    candidate = matched_payment(invoice, "20.00")
    invoice.reload.write_off!(on: @today)
    assert_equal BigDecimal(50), invoice.reload.written_off_amount
    candidate.reload.reverse!(decided_by: @user)
    after = assert_invariants(invoice, "reverse on written-off")
    assert_equal "written_off", after.status
    assert_equal BigDecimal(70), after.written_off_amount
    assert_equal BigDecimal(30), after.paid_amount
  end

  # A second request that loaded the candidate before the first finished. At 8948051d the stale confirm raised an
  # unhandled RecordInvalid and the stale reverse recorded a second payment_reversed event and learning correction.
  test "a match candidate is decided once: stale copies are refused under the lock" do
    invoice = invoice_in(:open_unpaid)
    transaction = Finance::Transaction.create!(user: @user, booked_on: @today - 2, description: "Synthetic Client", amount: "40.00", kind: "income",
      source_currency: "USD", entry_origin: "manual")
    candidate = Finance::ReceivableMatchCandidate.create!(user: @user, ledger_transaction: transaction, invoice: invoice, score: "0.9")
    stale = 4.times.map { Finance::ReceivableMatchCandidate.find(candidate.id) }
    candidate.confirm!(decided_by: @user)
    assert_equal "not_suggested", assert_raises(Finance::ReceivableMatchCandidate::InvalidOperation) { stale[0].confirm!(decided_by: @user) }.message
    assert_equal "not_suggested", assert_raises(Finance::ReceivableMatchCandidate::InvalidOperation) { stale[1].reject!(decided_by: @user) }.message
    assert_equal "not_suggested", assert_raises(Finance::ReceivableMatchCandidate::InvalidOperation) { stale[2].defer! }.message
    assert_equal 1, invoice.payments.reload.size
    confirmed = Finance::ReceivableMatchCandidate.find(candidate.id)
    candidate.reload.reverse!(decided_by: @user)
    assert_equal "not_confirmed", assert_raises(Finance::ReceivableMatchCandidate::InvalidOperation) { confirmed.reverse!(decided_by: @user) }.message
    assert_equal %w[partial_payment_recorded payment_match_confirmed payment_reversed], invoice.collection_events.order(:id).pluck(:kind)
    assert_invariants(invoice, "decided once")
  end

  test "one ledger transaction pays one invoice of its own owner, once" do
    invoice = invoice_in(:open_unpaid)
    second = invoice_in(:open_unpaid)
    transaction = Finance::Transaction.create!(user: @user, booked_on: @today - 2, description: "Synthetic Client", amount: "40.00", kind: "income",
      source_currency: "USD", entry_origin: "manual")
    invoice.record_payment!(amount: "40", received_on: @today - 2, ledger_transaction_id: transaction.id)
    assert_raises(ActiveRecord::RecordInvalid) { second.record_payment!(amount: "40", received_on: @today - 2, ledger_transaction_id: transaction.id) }
    assert_raises(ActiveRecord::RecordInvalid) { invoice.record_payment!(amount: "40", received_on: @today - 2, ledger_transaction_id: transaction.id) }
    assert_raises(ActiveRecord::RecordNotUnique) do
      Finance::ReceivablePayment.transaction(requires_new: true) do
        Finance::ReceivablePayment.new(user: @user, invoice: second, amount: "40", received_on: @today - 2, ledger_transaction_id: transaction.id).save!(validate: false)
      end
    end

    stranger = create(:user)
    theirs = Finance::Transaction.create!(user: stranger, booked_on: @today - 2, description: "Not yours", amount: "40.00", kind: "income",
      source_currency: "USD", entry_origin: "manual")
    assert_raises(ActiveRecord::RecordInvalid) { second.record_payment!(amount: "40", received_on: @today - 2, ledger_transaction_id: theirs.id) }
    assert_empty second.payments.reload
    assert_invariants(second, "refused links")
  end

  # PWA-039: an event without an explicit date used the UTC date.
  test "a collection event is dated with the person's own day" do
    invoice = invoice_in(:open_unpaid)
    travel_to Time.utc(2026, 12, 12, 1, 30) do # 19:30 on 11 December in Chicago
      event = Finance::ReceivableCollectionEvent.record!(invoice, "recommendation_accepted", metadata: {action: "send_reminder"})
      assert_equal Date.new(2026, 12, 11), event.effective_on
      assert_equal Date.new(2026, 12, 12), Finance::ReceivableCollectionEvent.record!(invoice, "recommendation_dismissed", effective_on: Date.new(2026, 12, 12)).effective_on
    end
  end
end
