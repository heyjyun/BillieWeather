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
end
