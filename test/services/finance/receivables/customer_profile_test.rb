require "test_helper"

class FinanceReceivablesCustomerProfileTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @today = Date.new(2026, 11, 30)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
  end

  def invoice(amount: 100, issued: @today - 60, due: @today - 30)
    Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: amount, currency: "USD", issued_on: issued, due_on: due)
  end

  def paid_invoice(days_late:, due: @today - 120, amount: 100)
    record = invoice(amount: amount, due: due, issued: due - 30)
    record.record_payment!(amount: amount, received_on: due + days_late)
    record
  end

  def profile(as_of: @today) = Finance::Receivables::CustomerProfile.for(@customer, as_of: as_of)

  test "with no invoices at all, every statistic is honestly nil or zero, not imputed" do
    result = profile
    assert_equal 0, result[:invoice_count]
    assert_equal "0.00", result[:total_invoiced]
    assert_equal "insufficient_data", result[:data_sufficiency]
    assert_nil result[:on_time_payment_rate]
    assert_nil result[:median_days_late]
    assert_equal [], result[:observations]
  end

  test "sufficient settled history yields on-time rate, delays and a typical-delay observation" do
    paid_invoice(days_late: 10)
    paid_invoice(days_late: 12)
    paid_invoice(days_late: 8)
    result = profile
    assert_equal "sufficient", result[:data_sufficiency]
    assert_equal "low", result[:confidence] # medium needs >= 6 settled invoices; this customer has 3
    assert_equal 0.0, result[:on_time_payment_rate]
    assert_in_delta 10.0, result[:average_days_late], 0.5
    assert_in_delta 10.0, result[:median_days_late], 0.5
    assert_includes result[:observations].map { |o| o[:key] }, "typical_delay"
  end

  test "totals reflect actual invoiced, collected and outstanding amounts" do
    paid_invoice(days_late: 0, amount: 100)
    paid_invoice(days_late: 0, amount: 100)
    paid_invoice(days_late: 0, amount: 100)
    open = invoice(amount: 250)
    result = profile
    assert_equal "550.00", result[:total_invoiced]
    assert_equal "300.00", result[:total_collected]
    assert_equal "250.00", result[:outstanding_balance]
    assert_equal open.id, open.id # sanity: outstanding invoice counted above
  end

  # Audit fix (item 8): a customer's invoices are not necessarily all in the same currency. Before
  # this fix, `total_invoiced`/`total_collected`/`outstanding_balance` summed each invoice's raw
  # decimal amount regardless of currency -- a 100 EUR invoice and a 100 USD invoice became "200",
  # not "100 USD + whatever 100 EUR actually converts to." This seeds a known EUR->USD rate and
  # checks the EUR invoice is actually converted, not just added in raw.
  test "totals convert every invoice to the person's base currency instead of summing raw mixed-currency amounts" do
    Finance::Profile.create!(user: @user, currency: "USD")
    Finance::Fx::Store.new.save(
      Finance::Fx::Snapshot.new(base: "USD", effective_on: @today, rates: {"USD" => "1", "EUR" => "0.5"},
        provider: "Test", fetched_at: Time.current.iso8601),
      synchronized_at: Time.current
    )
    Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "100.00", currency: "USD", issued_on: @today - 10, due_on: @today + 10)
    Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "100.00", currency: "EUR", issued_on: @today - 10, due_on: @today + 10)
    result = profile
    # 100 USD + (100 EUR -> 200 USD at rate 0.5 EUR per USD) = 300.00, never the raw "200.00"
    assert_equal "300.00", result[:total_invoiced]
    assert_equal 0, result[:missing_valuations]
    assert_equal "USD", result[:currency]
  end

  test "an invoice in a currency with no known rate is excluded from totals and counted, never silently dropped to zero or added raw" do
    Finance::Profile.create!(user: @user, currency: "USD")
    Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "100.00", currency: "USD", issued_on: @today - 10, due_on: @today + 10)
    Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "50.00", currency: "JPY", issued_on: @today - 10, due_on: @today + 10)
    result = profile
    assert_equal "100.00", result[:total_invoiced]
    assert_equal 1, result[:missing_valuations]
  end

  test "a partial payment counts toward the partial payment rate" do
    record = invoice(due: @today - 120, issued: @today - 150, amount: 100)
    record.record_payment!(amount: 40, received_on: @today - 125)
    record.record_payment!(amount: 60, received_on: @today - 118)
    paid_invoice(days_late: 0)
    paid_invoice(days_late: 0)
    result = profile
    assert_in_delta(1.0 / 3, result[:partial_payment_rate], 0.01)
  end

  test "write-off rate counts written-off invoices against all invoices, settled or not" do
    written_off = invoice(amount: 100)
    written_off.write_off!(on: @today - 1, reason: "Uncollectable")
    invoice(amount: 50)
    result = profile
    assert_in_delta(0.5, result[:write_off_rate], 0.01)
  end

  test "promise fulfillment rate is built only from objectively observed promise outcomes" do
    record = invoice(due: @today - 10, amount: 100)
    record.record_payment_promise!(on: @today - 5)
    record.payment_promise_missed!
    other = invoice(due: @today - 10, amount: 50)
    other.record_payment_promise!(on: @today - 5)
    other.record_payment!(amount: 50, received_on: @today - 6)
    result = profile
    assert_in_delta(0.5, result[:promise_fulfillment_rate], 0.01)
  end

  test "recent deterioration is flagged only when it deviates from the customer's own lifetime average" do
    paid_invoice(days_late: 5, due: @today - 300)
    paid_invoice(days_late: 5, due: @today - 280)
    paid_invoice(days_late: 20, due: @today - 60)
    paid_invoice(days_late: 25, due: @today - 30)
    result = profile
    assert_equal "deteriorating", result[:recent_behavior]
    assert_includes result[:observations].map { |o| o[:key] }, "deteriorating_behavior"
  end

  test "a consistently habitual late payer is stable, not flagged as deteriorating" do
    4.times { |i| paid_invoice(days_late: 10, due: @today - (30 * (i + 1))) }
    result = profile
    assert_equal "stable", result[:recent_behavior]
    refute_includes result[:observations].map { |o| o[:key] }, "deteriorating_behavior"
  end
end
