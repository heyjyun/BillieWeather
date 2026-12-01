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
end
