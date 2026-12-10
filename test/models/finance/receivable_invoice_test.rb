require "test_helper"

class FinanceReceivableInvoiceTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic Client")
    @invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "100.00", currency: "usd", issued_on: Date.new(2026, 10, 1), due_on: Date.new(2026, 10, 31))
  end

  test "partial then full payment settles the invoice on the completing date" do
    @invoice.record_payment!(amount: "40", received_on: Date.new(2026, 11, 2))
    assert_equal "open", @invoice.reload.status
    assert_equal BigDecimal(60), @invoice.outstanding
    @invoice.record_payment!(amount: "60", received_on: "2026-11-09")
    assert_equal "paid", @invoice.reload.status
    assert_equal Date.new(2026, 11, 9), @invoice.paid_on
    assert_equal "USD", @invoice.currency
  end

  # PWA-161: payments.amount is numeric(15,2), so 10.005 used to be stored as 10.01 while the event recorded 10.005.
  test "a payment with more than two decimals is refused, never rounded" do
    error = assert_raises(Finance::ReceivableInvoice::InvalidOperation) { @invoice.record_payment!(amount: "10.005", received_on: Date.new(2026, 11, 1)) }
    assert_equal "invalid_amount", error.message
    assert_empty @invoice.payments.reload
    assert_equal BigDecimal("10.5"), @invoice.record_payment!(amount: "10.50", received_on: Date.new(2026, 11, 1)).amount
  end

  test "overpayment, non-positive amounts and payments on closed invoices are refused" do
    assert_raises(Finance::ReceivableInvoice::InvalidOperation) { @invoice.record_payment!(amount: "100.01", received_on: Date.new(2026, 11, 1)) }
    assert_raises(Finance::ReceivableInvoice::InvalidOperation) { @invoice.record_payment!(amount: "0", received_on: Date.new(2026, 11, 1)) }
    assert_raises(Finance::ReceivableInvoice::InvalidOperation) { @invoice.record_payment!(amount: "abc", received_on: Date.new(2026, 11, 1)) }
    @invoice.write_off!(on: Date.new(2026, 11, 20), reason: "Uncollectable")
    assert_raises(Finance::ReceivableInvoice::InvalidOperation) { @invoice.record_payment!(amount: "1", received_on: Date.new(2026, 11, 21)) }
    assert_raises(Finance::ReceivableInvoice::InvalidOperation) { @invoice.write_off!(on: Date.new(2026, 11, 21)) }
  end

  test "a write-off records the remaining balance only" do
    @invoice.record_payment!(amount: "25", received_on: Date.new(2026, 11, 1))
    @invoice.write_off!(on: Date.new(2026, 11, 30), reason: "Closed business")
    @invoice.reload
    assert_equal "written_off", @invoice.status
    assert_equal BigDecimal(75), @invoice.written_off_amount
    assert_equal BigDecimal(0), @invoice.outstanding
  end

  test "amount cannot drop below what was already paid, and due date cannot precede issue date" do
    @invoice.record_payment!(amount: "50", received_on: Date.new(2026, 11, 1))
    refute @invoice.update(amount: "40")
    refute @invoice.update(due_on: Date.new(2026, 9, 1))
  end

  test "an invoice cannot reference another owner's customer, even through the database" do
    other = create(:user)
    record = Finance::ReceivableInvoice.new(user: other, customer: @customer, amount: 5, currency: "USD", issued_on: Date.current, due_on: Date.current)
    refute record.valid?
    assert_raises(ActiveRecord::InvalidForeignKey) { record.save!(validate: false) }
  end

  test "customer names are unique per owner, case-insensitively, but free across owners" do
    assert_equal @customer, Finance::ReceivableCustomer.named!(@user, "  synthetic   client ")
    refute Finance::ReceivableCustomer.new(user: @user, name: "SYNTHETIC CLIENT").valid?
    assert Finance::ReceivableCustomer.create!(user: create(:user), name: "Synthetic Client")
  end

  test "recording a payment emits a collection event, full vs partial" do
    @invoice.record_payment!(amount: "40", received_on: Date.new(2026, 11, 2))
    assert_equal ["partial_payment_recorded"], @invoice.collection_events.order(:id).pluck(:kind)
    @invoice.record_payment!(amount: "60", received_on: Date.new(2026, 11, 9))
    assert_equal ["partial_payment_recorded", "full_payment_recorded"], @invoice.collection_events.order(:id).pluck(:kind)
  end

  test "a write-off emits invoice_written_off and clears any active promise" do
    @invoice.record_payment_promise!(on: Date.new(2026, 11, 15), amount: "100")
    @invoice.write_off!(on: Date.new(2026, 11, 30), reason: "Closed business")
    refute @invoice.reload.promise_active?
    assert_includes @invoice.collection_events.order(:id).pluck(:kind), "invoice_written_off"
  end

  # Audit fix (item 1/2): a payment smaller than the promised amount must NOT auto-fulfill the
  # promise. Before this fix, any payment at all -- even $1 against a $100 promise -- immediately
  # cleared the promise and recorded "payment_promise_fulfilled", indistinguishable from the
  # customer actually paying what they said they would. This test previously asserted that exact
  # (buggy) behavior; it now asserts the fix.
  # promised_payment_on/amount are caller-supplied, but `promise_recorded_on` (the "paid since the
  # promise was made" cutoff) is stamped from the real clock (Date.current) when the promise is
  # recorded, so these tests pin the clock with travel_to to keep payment dates meaningfully
  # before/after it, instead of the rest of this file's fixed-historical-date style.
  test "a partial payment toward a promise does not fulfill it" do
    travel_to(Date.new(2026, 11, 10)) { @invoice.record_payment_promise!(on: Date.new(2026, 11, 20), amount: "100", note: "Said Friday") }
    assert @invoice.reload.promise_active?
    travel_to(Date.new(2026, 11, 15)) { @invoice.record_payment!(amount: "30", received_on: Date.new(2026, 11, 15)) }
    @invoice.reload
    assert @invoice.promise_active?, "a $30 payment must not fulfill a $100 promise"
    assert_equal "partially_fulfilled", @invoice.promise_status
    assert_equal %w[payment_promise_recorded partial_payment_recorded], @invoice.collection_events.order(:id).pluck(:kind)
  end

  test "a promise with no specific amount is fulfilled by any payment while it is active" do
    @invoice.record_payment_promise!(on: Date.new(2026, 11, 20), note: "Said Friday, no amount given")
    @invoice.record_payment!(amount: "30", received_on: Date.new(2026, 11, 18))
    refute @invoice.reload.promise_active?
    assert_equal %w[payment_promise_recorded partial_payment_recorded payment_promise_fulfilled], @invoice.collection_events.order(:id).pluck(:kind)
  end

  test "a promise is fulfilled once enough has been paid toward it, and flagged late if paid after the promised date" do
    travel_to(Date.new(2026, 11, 10)) { @invoice.record_payment_promise!(on: Date.new(2026, 11, 20), amount: "100") }
    travel_to(Date.new(2026, 11, 18)) { @invoice.record_payment!(amount: "30", received_on: Date.new(2026, 11, 18)) }
    assert @invoice.reload.promise_active?
    travel_to(Date.new(2026, 11, 25)) { @invoice.record_payment!(amount: "70", received_on: Date.new(2026, 11, 25)) }
    refute @invoice.reload.promise_active?
    fulfilled = @invoice.collection_events.find_by!(kind: "payment_promise_fulfilled")
    assert_equal true, fulfilled.metadata["late"]
    assert_equal "100.0", fulfilled.metadata["paid_toward_promise"] # 30 (Nov 18) + 70 (Nov 25), both since the promise was recorded
  end

  test "promise_status distinguishes unresolved, overdue_unresolved, partially_fulfilled and none" do
    # The dates are the person's local dates; a UTC person makes travel_to(Date) midnight that same local day.
    @user.update!(time_zone: "UTC")
    assert_equal "none", @invoice.promise_status
    travel_to(Date.new(2098, 12, 20)) { @invoice.record_payment_promise!(on: Date.new(2099, 1, 1), amount: "100") }
    travel_to(Date.new(2098, 12, 25)) { assert_equal "unresolved", @invoice.reload.promise_status }
    travel_to(Date.new(2099, 1, 2)) { assert_equal "overdue_unresolved", @invoice.reload.promise_status }
    travel_to(Date.new(2099, 1, 3)) { @invoice.record_payment!(amount: "10", received_on: Date.new(2099, 1, 3)) }
    assert_equal "partially_fulfilled", @invoice.reload.promise_status
  end

  test "promise and hold dates are the person's local date, not UTC, on a US evening" do
    @user.update!(time_zone: "Central Time (US & Canada)")
    # 20:30 in Chicago on Nov 19 is already Nov 20 in UTC.
    travel_to(Time.utc(2026, 11, 20, 2, 30)) do
      @invoice.record_payment_promise!(on: Date.new(2026, 11, 19), amount: "100")
      assert_equal Date.new(2026, 11, 19), @invoice.reload.promise_recorded_on
      assert_equal "unresolved", @invoice.promise_status, "the promised day has not ended where the person lives"
      @invoice.place_on_hold!(reason: "dispute", until_date: Date.new(2026, 11, 30))
      assert_equal Date.new(2026, 11, 19), @invoice.collection_events.find_by!(kind: "invoice_disputed").effective_on
    end
    travel_to(Time.utc(2026, 11, 21, 2, 30)) { assert_equal "overdue_unresolved", @invoice.reload.promise_status }
  end

  test "recording a new promise over an active one is a correction, not a fresh promise" do
    @invoice.record_payment_promise!(on: Date.new(2026, 11, 20), amount: "100")
    @invoice.record_payment_promise!(on: Date.new(2026, 12, 1), amount: "80")
    assert_equal Date.new(2026, 12, 1), @invoice.reload.promised_payment_on
    assert_equal %w[payment_promise_recorded outcome_corrected], @invoice.collection_events.order(:id).pluck(:kind)
    corrected = @invoice.collection_events.find_by!(kind: "outcome_corrected")
    assert_equal "2026-11-20", corrected.metadata["previous_promised_payment_on"]
    assert_equal "100.0", corrected.metadata["previous_promised_payment_amount"]
  end

  test "a payment promise can be missed explicitly, but only while active" do
    assert_raises(Finance::ReceivableInvoice::InvalidOperation) { @invoice.payment_promise_missed! }
    @invoice.record_payment_promise!(on: Date.new(2026, 11, 20))
    @invoice.payment_promise_missed!
    refute @invoice.reload.promise_active?
    assert_equal %w[payment_promise_recorded payment_promise_missed], @invoice.collection_events.order(:id).pluck(:kind)
  end

  test "a promised amount cannot exceed what is outstanding" do
    assert_raises(Finance::ReceivableInvoice::InvalidOperation) { @invoice.record_payment_promise!(on: Date.new(2026, 11, 20), amount: "200") }
  end

  test "placing an invoice on hold and releasing it" do
    @invoice.place_on_hold!(reason: "dispute", until_date: Date.new(2026, 11, 25))
    @invoice.reload
    assert @invoice.on_hold?(Date.new(2026, 11, 20))
    assert_equal ["invoice_disputed"], @invoice.collection_events.order(:id).pluck(:kind)
    @invoice.release_hold!
    refute @invoice.reload.on_hold?(Date.new(2026, 11, 20))
  end

  test "hold reason must be a known value" do
    assert_raises(Finance::ReceivableInvoice::InvalidOperation) { @invoice.place_on_hold!(reason: "bogus", until_date: Date.current) }
  end

  test "the daily sweep marks only promises whose date has already passed, and only once" do
    @invoice.record_payment_promise!(on: Date.new(2026, 11, 20))
    future = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "50.00", currency: "USD",
      issued_on: Date.new(2026, 10, 1), due_on: Date.new(2026, 12, 31))
    future.record_payment_promise!(on: Date.new(2026, 12, 15))

    assert_equal 1, Finance::ReceivableInvoice.sweep_missed_promises!(@user, as_of: Date.new(2026, 11, 21))
    refute @invoice.reload.promise_active?
    assert future.reload.promise_active?, "a promise not yet due is never inferred as missed"
    assert_equal 0, Finance::ReceivableInvoice.sweep_missed_promises!(@user, as_of: Date.new(2026, 11, 22)), "already-missed promises are not reprocessed"
  end
end
