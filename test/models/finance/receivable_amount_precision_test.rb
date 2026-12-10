require "test_helper"

# PWA-161 follow-up: the receivable money columns are numeric(15,2), and both PostgreSQL and the Active Record
# decimal type round a third decimal without a word. At 8948051d an invoice for "100.005" was stored as 100.01, a
# promise for "10.005" as 10.01 (while its event said 10.005), and an imported history's "400.004" payment as
# 400.00. Every receivable amount is now stored exactly as entered or refused (Finance::Receivables::ExactAmount).
class Finance::ReceivableAmountPrecisionTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic Client")
  end

  def build(amount:, currency: "USD")
    Finance::ReceivableInvoice.new(user: @user, customer: @customer, amount: amount, currency: currency, issued_on: Date.new(2026, 10, 1), due_on: Date.new(2026, 10, 31))
  end

  def invoice(amount: "100.00", currency: "USD") = build(amount: amount, currency: currency).tap(&:save!)

  def refused(code, &block)
    assert_equal code, assert_raises(Finance::ReceivableInvoice::InvalidOperation, &block).message
  end

  test "an invoice amount with more decimals than the column holds is refused with a stable error, never rounded" do
    ["100.005", "100.001", "0.009", BigDecimal("100.005"), 100.005, "100.000001"].each do |amount|
      record = build(amount: amount)
      refute record.valid?, amount.inspect
      assert record.errors.of_kind?(:amount, :amount_precision), "#{amount.inspect}: #{record.errors.details.inspect}"
    end
    assert_no_difference -> { Finance::ReceivableInvoice.count } do
      assert_raises(ActiveRecord::RecordInvalid) { invoice(amount: "100.005") }
    end
  end

  test "plain amounts are stored exactly" do
    {"100" => "100.0", "100.5" => "100.5", "100.50" => "100.5", " 1250.75 " => "1250.75", "0.01" => "0.01", 250 => "250.0",
     BigDecimal("19.99") => "19.99", 19.99 => "19.99", "100.500" => "100.5"}.each do |input, stored|
      assert_equal BigDecimal(stored), invoice(amount: input).reload.amount, input.inspect
    end
  end

  test "exponent text, NaN, Infinity, separators and empty text are not amounts" do
    ["1e3", "1E3", "0.1e2", "NaN", "Infinity", "-Infinity", "1,000.00", "$100", "abc", "", "  ", "0x10", "1_000", ".5", "5.", nil,
     BigDecimal("NaN"), BigDecimal("Infinity"), Float::NAN, Float::INFINITY].each do |amount|
      record = build(amount: amount)
      refute record.valid?, amount.inspect
      assert record.errors.include?(:amount), amount.inspect
    end
    ["0", "0.00", "-5", "-0.01", "10000000000000"].each { |amount| refute build(amount: amount).valid?, amount }
  end

  test "a currency with fewer decimal places is held to its own, a three-decimal one to the column's two" do
    refute build(amount: "100.5", currency: "JPY").valid?
    assert build(amount: "100", currency: "JPY").valid?
    assert build(amount: "100.00", currency: "JPY").valid?, "trailing zeros are not digits"
    refute build(amount: "1.234", currency: "KWD").valid?, "numeric(15,2) cannot store fils"
    assert build(amount: "1.23", currency: "KWD").valid?
    assert build(amount: "1.23", currency: "ZZZ").valid?, "an unregistered code gets the column's two places"
    refute build(amount: "1.234", currency: "ZZZ").valid?
  end

  test "stored rows are left alone: a legacy value is not re-validated until its amount or currency changes" do
    legacy = invoice(amount: "100", currency: "JPY")
    legacy.update_columns(amount: BigDecimal("100.50")) # as a row written before this rule
    legacy = Finance::ReceivableInvoice.find(legacy.id)
    assert legacy.update(note: "Still editable"), legacy.errors.full_messages.inspect
    assert_equal BigDecimal("100.5"), legacy.reload.amount
    legacy.place_on_hold!(reason: "dispute", until_date: Date.new(2027, 1, 31))
    refute legacy.update(amount: "200.5"), "a new amount is checked"
    assert legacy.reload.update(amount: "200")
  end

  test "changing the currency re-checks the stored amount against the new currency" do
    record = invoice(amount: "100.50", currency: "USD")
    refute record.update(currency: "JPY")
    assert record.errors.of_kind?(:amount, :amount_precision)
    assert_equal "USD", record.reload.currency
  end

  test "a payment amount with too many decimals, an exponent or a non-number is refused" do
    record = invoice
    ["10.005", "0.001", "1e1", "NaN", "Infinity", "-1", "0", "", nil, "ten", 10.005].each do |amount|
      refused("invalid_amount") { record.record_payment!(amount: amount, received_on: "2026-11-01") }
    end
    assert_empty record.payments.reload
    assert_empty record.collection_events
    jpy = invoice(amount: "1000", currency: "JPY")
    refused("invalid_amount") { jpy.record_payment!(amount: "100.5", received_on: "2026-11-01") }
    assert_equal BigDecimal(100), jpy.record_payment!(amount: "100", received_on: "2026-11-01").amount
    assert_equal BigDecimal("10.5"), record.record_payment!(amount: 10.5, received_on: "2026-11-01").amount, "a JSON number"
  end

  test "a payment row written outside record_payment! is held to the same rule" do
    record = invoice
    payment = Finance::ReceivablePayment.new(user: @user, invoice: record, amount: "10.005", received_on: Date.new(2026, 11, 1))
    refute payment.valid?
    assert payment.errors.of_kind?(:amount, :amount_precision)
    assert Finance::ReceivablePayment.new(user: @user, invoice: record, amount: "10.01", received_on: Date.new(2026, 11, 1)).valid?
  end

  test "a promise amount with too many decimals is refused: nothing is stored and no event says otherwise" do
    record = invoice
    ["10.005", "1e1", "NaN", "Infinity", "0", "-5", "100.01"].each do |amount|
      refused("invalid_amount") { record.record_payment_promise!(on: "2026-12-20", amount: amount) }
    end
    assert_nil record.reload.promised_payment_on
    assert_empty record.collection_events
    record.record_payment_promise!(on: "2026-12-20", amount: "10.05")
    assert_equal BigDecimal("10.05"), record.reload.promised_payment_amount
    assert_equal "10.05", record.collection_events.last.metadata["promised_payment_amount"]
    refute record.update(promised_payment_amount: "10.005"), "a direct write is validated too"
  end

  test "an imported history with an inexact invoice, payment or credit note amount is refused and writes nothing" do
    base = {customer: @customer, currency: "USD", number: "IMP-1", issued_on: Date.new(2026, 2, 1), due_on: Date.new(2026, 3, 1)}
    good = [base.merge(number: "IMP-0", amount: "50.00"), [[:payment, {amount: "50", received_on: "2026-02-10"}]]]
    assert_no_difference -> { Finance::ReceivableInvoice.count }, -> { Finance::ReceivablePayment.count } do
      assert_raises(ActiveRecord::RecordInvalid) do
        Finance::ReceivableInvoice.import_histories!(user: @user, histories: [good, [base.merge(amount: "1000.005"), []]])
      end
      refused("invalid_amount") do
        Finance::ReceivableInvoice.import_histories!(user: @user, histories: [good, [base.merge(amount: "1000.00"), [[:payment, {amount: "400.004", received_on: "2026-02-10"}]]]])
      end
      refused("invalid_amount") do
        Finance::ReceivableInvoice.import_histories!(user: @user, histories: [good, [base.merge(amount: "1000.00"), [[:credit_note, {amount: "0.004"}]]]])
      end
      refused("invalid_amount") do
        Finance::ReceivableInvoice.import_histories!(user: @user, histories: [good, [base.merge(amount: "1000.00"), [[:payment, {amount: "1e2", received_on: "2026-02-10"}]]]])
      end
    end
    imported = Finance::ReceivableInvoice.import_histories!(user: @user, histories: [good, [base.merge(amount: "1000.10"), [[:credit_note, {amount: "0.10"}], [:payment, {amount: "400.25", received_on: "2026-02-10"}]]]])
    assert_equal [BigDecimal(50), BigDecimal(1000)], imported.map { |record| record.reload.amount }
    assert_equal [BigDecimal(50), BigDecimal("400.25")], Finance::ReceivablePayment.where(invoice_id: imported.map(&:id)).order(:id).pluck(:amount)
  end

  test "a write-off writes off exactly what is owed" do
    record = invoice(amount: "100.10")
    record.record_payment!(amount: "33.33", received_on: "2026-11-01")
    record.write_off!(on: "2026-11-30")
    assert_equal BigDecimal("66.77"), record.reload.written_off_amount
    assert_equal record.amount, record.paid_amount + record.written_off_amount
  end
end
