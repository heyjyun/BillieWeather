require "test_helper"
require_relative "../../../support/billie_method_stub"

# Closes the app-side gap found in the Receivables Intelligence 2.0 audit: outcome recording
# (payment, write-off, payment promise, collection hold) was web-only. Same model-layer behavior as
# Finance::ReceivableInvoicesController, exposed to the apps.
class ClientApi::V1::ReceivableInvoicesControllerTest < ActionDispatch::IntegrationTest
  include BillieMethodStub

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
    @invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "500.00", currency: "USD",
      issued_on: Date.current - 30, due_on: Date.current - 5)
    @other = create(:onboarded_user, usage_region: "US")
    @auth = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(@user).first}"}
  end

  test "requires a bearer token" do
    post "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/payment", params: {amount: "100"}
    assert_response :unauthorized
  end

  test "recording a payment" do
    post "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/payment", params: {amount: "200", received_on: Date.current.iso8601}, headers: @auth
    assert_response :success
    assert_equal "300.00", response.parsed_body.dig("invoice", "outstanding_amount")
  end

  test "an amount beyond what is owed is rejected with the operation's error code" do
    post "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/payment", params: {amount: "9999"}, headers: @auth
    assert_response :unprocessable_entity
    assert_equal "invalid_amount", response.parsed_body["error"]
  end

  test "recording and missing a payment promise" do
    post "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/promise", params: {on: (Date.current + 5).iso8601, amount: "100"}, headers: @auth
    assert_response :success
    assert_equal (Date.current + 5).iso8601, response.parsed_body.dig("invoice", "promised_payment_on")
    post "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/promise_missed", headers: @auth
    assert_response :success
    assert_nil response.parsed_body.dig("invoice", "promised_payment_on")
  end

  test "placing and releasing a collection hold" do
    post "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/hold", params: {reason: "dispute", until: (Date.current + 10).iso8601}, headers: @auth
    assert_response :success
    assert_equal "dispute", response.parsed_body.dig("invoice", "hold_reason")
    delete "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/hold", headers: @auth
    assert_response :success
    assert_nil response.parsed_body.dig("invoice", "hold_reason")
  end

  test "explicit write-off" do
    post "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/write_off", params: {reason: "Uncollectable"}, headers: @auth
    assert_response :success
    assert_equal "written_off", response.parsed_body.dig("invoice", "status")
  end

  test "another person's invoice is a 404" do
    post "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/payment", params: {amount: "1"},
      headers: {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(@other).first}"}
    assert_response :not_found
  end

  test "with the flag off, every action answers 404" do
    stub_method(Finance::Receivables, :enabled?, false) do
      post "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/payment", params: {amount: "1"}, headers: @auth
      assert_response :not_found
    end
  end

  # PWA-156: at 8948051d two identical POSTs (an app retry after a timeout) recorded two payments of 10 and left
  # 80 outstanding of 100.
  test "a payment retried with the same client_request_id is recorded once and answered the same" do
    path = "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/payment"
    body = {amount: "10", received_on: Date.current.iso8601, client_request_id: "5d5f7a0e-33c1-4a55-9f0b-0c8f1f1e2a01"}
    post path, params: body, headers: @auth, as: :json
    assert_response :success
    first = response.parsed_body
    assert_nil response.headers["Idempotent-Replayed"]
    assert_no_difference -> { Finance::ReceivablePayment.count }, -> { Finance::ReceivableCollectionEvent.count } do
      post path, params: body, headers: @auth, as: :json
    end
    assert_response :success
    assert_equal first, response.parsed_body
    assert_equal "true", response.headers["Idempotent-Replayed"]
    assert_equal "490.00", first.dig("invoice", "outstanding_amount")
    assert_equal BigDecimal(490), @invoice.reload.outstanding
  end

  test "the same client_request_id with a different amount is refused, and a malformed id is refused" do
    path = "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/payment"
    post path, params: {amount: "10", received_on: Date.current.iso8601, client_request_id: "retry-key-0001"}, headers: @auth
    post path, params: {amount: "20", received_on: Date.current.iso8601, client_request_id: "retry-key-0001"}, headers: @auth
    assert_response :unprocessable_entity
    assert_equal "client_request_id_reused", response.parsed_body["error"]
    post path, params: {amount: "20", client_request_id: "no"}, headers: @auth
    assert_response :unprocessable_entity
    assert_equal "invalid_client_request_id", response.parsed_body["error"]
    assert_equal 1, @invoice.payments.reload.size
  end

  test "without a client_request_id two posts are two payments, as before" do
    2.times { post "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/payment", params: {amount: "10"}, headers: @auth }
    assert_equal 2, @invoice.payments.reload.size
  end

  # PWA-161 follow-up: a promise for "100.005" was stored as 100.01.
  test "payment and promise amounts with too many decimals, or in exponent notation, are refused" do
    [["payment", {amount: "10.005"}], ["payment", {amount: "1e1"}], ["payment", {amount: 10.005}],
     ["promise", {on: (Date.current + 5).iso8601, amount: "100.005"}], ["promise", {on: (Date.current + 5).iso8601, amount: "1e2"}]].each do |action, params|
      post "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/#{action}", params: params, headers: @auth, as: :json
      assert_response :unprocessable_entity, "#{action} #{params}"
      assert_equal "invalid_amount", response.parsed_body["error"]
    end
    assert_empty @invoice.payments.reload
    assert_nil @invoice.reload.promised_payment_on
    post "/api/client/v1/finance/receivable_invoices/#{@invoice.id}/payment", params: {amount: 10.5}, headers: @auth, as: :json
    assert_response :success
    assert_equal "489.50", response.parsed_body.dig("invoice", "outstanding_amount")
  end
end
