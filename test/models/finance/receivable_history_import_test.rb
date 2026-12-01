require "test_helper"

# Finance::ReceivableInvoice.import_histories!: a recorded history replayed with the rules of
# record_payment!, write_off! and update!, written in bulk, ends where those methods end.
class Finance::ReceivableHistoryImportTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, usage_region: "US")
  end

  def histories(customer)
    base = {customer: customer, currency: "USD", due_on: Date.new(2026, 3, 1), issued_on: Date.new(2026, 2, 1)}
    [
      [base.merge(number: "INV-1", amount: "1000.00", note: "Design"), [[:payment, {amount: "400", received_on: "2026-02-10"}], [:payment, {amount: "600", received_on: "2026-03-05"}]]],
      [base.merge(number: "INV-2", amount: "500.00"), [[:credit_note, {amount: "100", append_note: "Credit"}], [:payment, {amount: "150", received_on: "2026-02-20"}]]],
      [base.merge(number: "INV-3", amount: "300.00"), [[:payment, {amount: "100", received_on: "2026-02-15"}], [:write_off, {on: "2026-06-01", reason: "Gone"}]]],
      [base.merge(number: "INV-4", amount: "250.00"), [[:hold, {hold_reason: "dispute", collection_hold_until: Date.new(2026, 12, 31)}]]]
    ]
  end

  # The same history through the model's own methods, as the importer used to write it.
  def one_by_one(user)
    customer = Finance::ReceivableCustomer.named!(user, "Northwind Synthetic")
    histories(customer).each do |attributes, events|
      invoice = Finance::ReceivableInvoice.create!(attributes.merge(user: user))
      events.each do |event, options|
        case event
        when :payment then invoice.record_payment!(**options)
        when :write_off then invoice.reload.write_off!(**options)
        when :credit_note then invoice.update!(amount: invoice.amount - BigDecimal(options[:amount]), note: [invoice.note, options[:append_note]].compact.join(" · ").first(1000))
        when :hold then invoice.update!(options)
        end
      end
    end
  end

  def described(user)
    Finance::ReceivableInvoice.where(user_id: user.id).order(:number).includes(:payments).map do |invoice|
      [invoice.number, invoice.status, invoice.amount.to_s, invoice.note, invoice.paid_on, invoice.written_off_on, invoice.written_off_amount&.to_s,
        invoice.write_off_reason, invoice.hold_reason, invoice.collection_hold_until, invoice.payments.map { |payment| [payment.amount.to_s, payment.received_on, payment.note] }]
    end
  end

  test "bulk history equals the model methods, in two inserts" do
    other = create(:onboarded_user, usage_region: "US")
    one_by_one(other)
    customer = Finance::ReceivableCustomer.named!(@user, "Northwind Synthetic")
    inserts = 0
    counter = ->(*, payload) { inserts += 1 if payload[:sql].start_with?("INSERT") }
    ActiveSupport::Notifications.subscribed(counter, "sql.active_record") { Finance::ReceivableInvoice.import_histories!(user: @user, histories: histories(customer)) }
    assert_equal described(other), described(@user)
    assert_equal 2, inserts
    assert_equal %w[paid open written_off open], Finance::ReceivableInvoice.where(user_id: @user.id).order(:number).pluck(:status)
  end

  test "the same refusals as record_payment!, and nothing is written" do
    customer = Finance::ReceivableCustomer.named!(@user, "Northwind Synthetic")
    base = {customer: customer, currency: "USD", issued_on: Date.new(2026, 2, 1), due_on: Date.new(2026, 3, 1), amount: "100"}
    {
      "invalid_amount" => [[:payment, {amount: "150", received_on: "2026-02-10"}]],
      "before_issue" => [[:payment, {amount: "10", received_on: "2026-01-10"}]],
      "not_open" => [[:payment, {amount: "100", received_on: "2026-02-10"}], [:payment, {amount: "1", received_on: "2026-02-11"}]]
    }.each do |code, events|
      error = assert_raises(Finance::ReceivableInvoice::InvalidOperation) do
        Finance::ReceivableInvoice.import_histories!(user: @user, histories: [[base.merge(number: "OK-1"), []], [base.merge(number: "BAD"), events]])
      end
      assert_equal code, error.message
    end
    assert_raises(ActiveRecord::RecordInvalid) do
      Finance::ReceivableInvoice.import_histories!(user: @user, histories: [[base.merge(number: "C"), [[:payment, {amount: "60", received_on: "2026-02-10"}], [:credit_note, {amount: "50", append_note: nil}]]]])
    end
    assert_equal 0, Finance::ReceivableInvoice.where(user_id: @user.id).count
  end

  test "another person's customer is refused" do
    stranger = Finance::ReceivableCustomer.named!(create(:onboarded_user, usage_region: "US"), "Elsewhere")
    assert_raises(ActiveRecord::RecordInvalid) do
      Finance::ReceivableInvoice.import_histories!(user: @user, histories: [[{customer: stranger, number: "X", currency: "USD", amount: "5",
                                                                              issued_on: Date.new(2026, 1, 1), due_on: Date.new(2026, 1, 2)}, []]])
    end
  end
end
