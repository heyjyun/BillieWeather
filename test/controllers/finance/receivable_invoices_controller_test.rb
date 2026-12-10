require "test_helper"
require_relative "../../support/billie_method_stub"

# Receivables Intelligence 2.0 outcome actions (payment promise, collection hold) on top of the
# existing payment/write_off actions covered by test/integration/finance_receivables_test.rb.
class Finance::ReceivableInvoicesControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar
  include BillieMethodStub

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
    @invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "500.00", currency: "USD",
      issued_on: Date.current - 30, due_on: Date.current - 5)
    @other = create(:onboarded_user, usage_region: "US")
    other_customer = Finance::ReceivableCustomer.create!(user: @other, name: "Other Tenant Co")
    @foreign = Finance::ReceivableInvoice.create!(user: @other, customer: other_customer, amount: "900.00", currency: "USD",
      issued_on: Date.current - 10, due_on: Date.current)
    sign_in @user
    get finance_receivables_path # establishes the session cookie
    assert_response :success
  end

  test "recording and missing a payment promise is audited" do
    post promise_finance_receivable_invoice_path(@invoice), params: {promise: {on: (Date.current + 5).iso8601, amount: "200", note: "Said Friday"}}
    assert_redirected_to finance_receivables_path
    @invoice.reload
    assert_equal Date.current + 5, @invoice.promised_payment_on
    assert_equal BigDecimal(200), @invoice.promised_payment_amount

    post promise_missed_finance_receivable_invoice_path(@invoice)
    assert_redirected_to finance_receivables_path
    assert_nil @invoice.reload.promised_payment_on
    assert_equal %w[payment_promise_recorded payment_promise_missed],
      Finance::ReceivableCollectionEvent.where(invoice: @invoice).order(:id).pluck(:kind)
  end

  test "a promise cannot be marked missed twice" do
    post promise_finance_receivable_invoice_path(@invoice), params: {promise: {on: (Date.current + 5).iso8601}}
    post promise_missed_finance_receivable_invoice_path(@invoice)
    post promise_missed_finance_receivable_invoice_path(@invoice)
    assert_equal "There is no active payment promise to mark as missed.", flash[:alert]
  end

  test "a payment arriving while a promise is active resolves it as fulfilled, not missed" do
    post promise_finance_receivable_invoice_path(@invoice), params: {promise: {on: (Date.current + 5).iso8601}}
    post payment_finance_receivable_invoice_path(@invoice), params: {payment: {amount: "500.00", received_on: Date.current.iso8601}}
    @invoice.reload
    assert_nil @invoice.promised_payment_on
    assert_includes Finance::ReceivableCollectionEvent.where(invoice: @invoice).pluck(:kind), "payment_promise_fulfilled"
  end

  test "placing and releasing a collection hold" do
    post hold_finance_receivable_invoice_path(@invoice), params: {hold: {reason: "dispute", until: (Date.current + 14).iso8601}}
    assert_redirected_to finance_receivables_path
    @invoice.reload
    assert_equal "dispute", @invoice.hold_reason
    assert_equal Date.current + 14, @invoice.collection_hold_until

    delete hold_finance_receivable_invoice_path(@invoice)
    assert_redirected_to finance_receivables_path
    @invoice.reload
    assert_nil @invoice.hold_reason
    assert_nil @invoice.collection_hold_until
  end

  test "an invalid hold reason is rejected" do
    post hold_finance_receivable_invoice_path(@invoice), params: {hold: {reason: "not_a_reason", until: (Date.current + 14).iso8601}}
    assert_nil @invoice.reload.hold_reason
  end

  test "another person's invoice cannot receive a promise or hold action" do
    post promise_finance_receivable_invoice_path(@foreign), params: {promise: {on: (Date.current + 5).iso8601}}
    assert_response :not_found
    post hold_finance_receivable_invoice_path(@foreign), params: {hold: {reason: "dispute", until: (Date.current + 5).iso8601}}
    assert_response :not_found
    @foreign.reload
    assert_nil @foreign.promised_payment_on
    assert_nil @foreign.hold_reason
  end

  test "with the flag off, outcome routes answer 404" do
    stub_method(Finance::Receivables, :enabled?, false) do
      post promise_finance_receivable_invoice_path(@invoice), params: {promise: {on: (Date.current + 5).iso8601}}
      assert_response :not_found
    end
  end

  # PWA-156: a double click on "Save payment" (or a browser re-submit) posted the form twice and recorded two
  # payments. The form now carries a client_request_id generated when the page is rendered.
  test "the payment form carries a client request id, and submitting it twice records one payment and one audit event" do
    get finance_receivables_path
    ids = css_select("form[action='#{payment_finance_receivable_invoice_path(@invoice)}'] input[name='payment[client_request_id]']").map { |input| input["value"] }
    assert_equal 1, ids.size
    assert_match Finance::ReceivableInvoice::CLIENT_REQUEST_ID, ids.first
    payment = {amount: "100.00", received_on: Date.current.iso8601, client_request_id: ids.first}
    assert_difference -> { Finance::ReceivablePayment.count } => 1, -> { Finance::AuditEvent.where(user: @user, subject_type: "ReceivablePayment").count } => 1 do
      2.times do
        post payment_finance_receivable_invoice_path(@invoice), params: {payment: payment}
        assert_redirected_to finance_receivables_path
        assert_equal I18n.t("billie.receivables.flash.payment_recorded"), flash[:notice]
      end
    end
    assert_equal BigDecimal(400), @invoice.reload.outstanding
    get finance_receivables_path
    refute_includes css_select("input[name='payment[client_request_id]']").map { |input| input["value"] }, ids.first, "the next form is a new action"

    post payment_finance_receivable_invoice_path(@invoice), params: {payment: payment.merge(amount: "50.00")}
    assert_equal I18n.t("billie.receivables.errors.client_request_id_reused"), flash[:alert]
    assert_equal BigDecimal(400), @invoice.reload.outstanding
  end

  # PWA-161 follow-up: "100.005" was saved as 100.01 and a promise for "10.005" as 10.01.
  test "invoice and promise amounts with too many decimals are refused with a message, never rounded" do
    assert_no_difference -> { Finance::ReceivableInvoice.count } do
      post finance_receivable_invoices_path, params: {receivable_invoice: {customer_name: "Acme Synthetic", currency: "USD", amount: "100.005",
        issued_on: Date.current.iso8601, due_on: (Date.current + 30).iso8601}}
    end
    assert_response :unprocessable_entity
    assert_includes response.body, I18n.t("billie.receivables.errors.amount_precision")

    patch finance_receivable_invoice_path(@invoice), params: {receivable_invoice: {amount: "500.005"}}
    assert_response :unprocessable_entity
    assert_equal BigDecimal(500), @invoice.reload.amount

    post promise_finance_receivable_invoice_path(@invoice), params: {promise: {on: (Date.current + 5).iso8601, amount: "10.005"}}
    assert_equal I18n.t("billie.receivables.errors.invalid_amount"), flash[:alert]
    assert_nil @invoice.reload.promised_payment_on
  end

  # At 8948051d lowering the amount of a written-off invoice below its write-off was a database check violation.
  test "the amount of a written-off invoice cannot be edited" do
    post payment_finance_receivable_invoice_path(@invoice), params: {payment: {amount: "100.00", received_on: Date.current.iso8601}}
    post write_off_finance_receivable_invoice_path(@invoice), params: {confirm: "1"}
    assert_equal "written_off", @invoice.reload.status
    ["300.00", "900.00"].each do |amount|
      patch finance_receivable_invoice_path(@invoice), params: {receivable_invoice: {amount: amount}}
      assert_response :unprocessable_entity
    end
    @invoice.reload
    assert_equal BigDecimal(500), @invoice.amount
    assert_equal BigDecimal(400), @invoice.written_off_amount
  end
end
