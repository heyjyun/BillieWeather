require "test_helper"

class FinanceReceivablesExpectedCollectionsProviderTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, currency: "USD")
    @today = Date.new(2026, 11, 30)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
  end

  def invoice(amount: 100, issued: @today - 60, due: @today - 10)
    Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: amount, currency: "USD", issued_on: issued, due_on: due)
  end

  def paid_invoice(days_late:, due: @today - 120)
    record = invoice(due: due, issued: due - 30)
    record.record_payment!(amount: record.amount, received_on: due + days_late)
    record
  end

  def provide(as_of: @today, horizon_days: 90) = Finance::Receivables::ExpectedCollectionsProvider.call(user: @user, as_of: as_of, horizon_days: horizon_days)

  test "a scored invoice the model expects to collect appears, weighted by its probability" do
    3.times { paid_invoice(days_late: 0) }
    open = invoice(amount: 500)
    entries = provide
    entry = entries.find { |item| item[:invoice_id] == open.id }
    refute_nil entry
    assert_equal "USD", entry[:currency]
    assert entry[:expected_amount] < BigDecimal(500)
    refute entry[:already_counted_as_recurring_income]
    assert_nil entry[:matched_recurring_rule_id]
  end

  test "an invoice with insufficient history (no probability at all) is excluded" do
    invoice(amount: 500)
    assert_empty provide
  end

  test "an invoice expected beyond the requested horizon is excluded" do
    3.times { paid_invoice(days_late: 0) }
    open = invoice(amount: 500)
    entries = provide(horizon_days: 0)
    refute(entries.any? { |item| item[:invoice_id] == open.id })
  end

  test "a customer whose past payments were posted through a recurring rule is flagged to avoid double-counting" do
    3.times { paid_invoice(days_late: 0) }
    open = invoice(amount: 500)
    rule = Finance::RecurringRule.create!(user: @user, name: "Acme retainer", frequency: "monthly", start_on: @today - 180)
    linked_transaction = Finance::Transaction.create!(user: @user, booked_on: @today - 30, description: "Acme Synthetic retainer",
      amount: "100.00", kind: "income", source_currency: "USD", entry_origin: "manual", recurring_rule_id: rule.id, recurring_on: @today - 30)
    settled = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "100.00", currency: "USD",
      issued_on: @today - 60, due_on: @today - 35)
    settled.record_payment!(amount: "100.00", received_on: @today - 30, ledger_transaction_id: linked_transaction.id)
    entry = provide.find { |item| item[:invoice_id] == open.id }
    assert entry[:already_counted_as_recurring_income]
    assert_equal rule.id, entry[:matched_recurring_rule_id]
  end

  test "total_by_date sums expected amounts per expected payment date" do
    3.times { paid_invoice(days_late: 0) }
    invoice(amount: 500)
    totals = Finance::Receivables::ExpectedCollectionsProvider.total_by_date(user: @user, as_of: @today)
    assert totals.values.sum.positive?
  end
end
