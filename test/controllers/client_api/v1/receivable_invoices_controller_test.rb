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
end
