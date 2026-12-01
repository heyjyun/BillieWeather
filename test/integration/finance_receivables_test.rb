require "test_helper"
require_relative "../support/billie_method_stub"

class FinanceReceivablesTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar
  include BillieMethodStub

  PASSWORD = "a-long-test-password-1"
  MockResult = Struct.new(:text, :provider_name)

  setup do
    travel_to Time.zone.local(2026, 11, 30, 12)
    @user = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    Finance::Profile.create!(user: @user, currency: "USD", current_balance: "1000", balance_source: "manual")
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Zephyr Synthetic Ltd")
    @invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, number: "INV-7", amount: "500.00", currency: "USD",
      issued_on: Date.current - 60, due_on: Date.current - 40)
    @other = create(:onboarded_user, usage_region: "US")
    other_customer = Finance::ReceivableCustomer.create!(user: @other, name: "Other Tenant Co")
    @foreign = Finance::ReceivableInvoice.create!(user: @other, customer: other_customer, amount: "900.00", currency: "USD", issued_on: Date.current - 10, due_on: Date.current)
  end

  teardown { travel_back }

  test "signed-out visitors are sent to sign in" do
    get finance_receivables_path
    assert_redirected_to new_user_session_path
  end

  test "the forecast module shows three tabs and the risk page shows only the person's own invoices" do
    sign_in @user
    get finance_receivables_path
    assert_response :success
    assert_select "#module-tabs a", count: 3
    assert_select "#module-tabs a.is-active[href='#{finance_receivables_path}']"
    assert_select "#receivable-invoice-#{@invoice.id}[data-classification='overdue']"
    assert_select "#receivables-insufficient"
    assert_select "body", text: /Insufficient data/
    assert_no_match(/Other Tenant Co/, response.body)
    assert_select "#receivables-model", text: /baseline-heuristic-v1.*Uncalibrated estimate/m

    get finance_forecast_path
    assert_response :success
    assert_select "#module-tabs a.is-active[href='#{finance_forecast_path}']"
    assert_select "select#engine"
    assert_select "#forecast-receivables-layer"
  end

  test "create, partial payment, explicit write-off and delete are audited" do
    sign_in @user
    assert_difference -> { Finance::ReceivableInvoice.where(user: @user).count } => 1, -> { Finance::ReceivableCustomer.where(user: @user).count } => 1 do
      post finance_receivable_invoices_path, params: {receivable_invoice: {customer_name: "New Synthetic Client", number: "A-1", amount: "120.50", currency: "usd",
                                                                           issued_on: Date.current.iso8601, due_on: (Date.current + 30).iso8601}}
    end
    assert_redirected_to finance_receivables_path
    created = Finance::ReceivableInvoice.where(user: @user).order(:id).last
    assert_equal "USD", created.currency

    post payment_finance_receivable_invoice_path(@invoice), params: {payment: {amount: "200", received_on: Date.current.iso8601}}
    assert_equal BigDecimal(300), @invoice.reload.outstanding
    post payment_finance_receivable_invoice_path(@invoice), params: {payment: {amount: "9999", received_on: Date.current.iso8601}}
    assert_equal "Enter an amount greater than zero and no more than what is still owed.", flash[:alert]

    post write_off_finance_receivable_invoice_path(@invoice), params: {reason: "Closed"}
    assert_equal "open", @invoice.reload.status, "no write-off without the explicit confirmation"
    post write_off_finance_receivable_invoice_path(@invoice), params: {reason: "Closed", confirm: "1"}
    assert_equal "written_off", @invoice.reload.status
    assert_equal BigDecimal(300), @invoice.written_off_amount

    patch finance_receivable_invoice_path(created), params: {receivable_invoice: {customer_name: "New Synthetic Client", amount: "150", collection_hold_until: (Date.current + 5).iso8601, hold_reason: "dispute"}}
    assert_redirected_to finance_receivables_path
    assert_equal "dispute", created.reload.hold_reason

    delete finance_receivable_invoice_path(created)
    assert_not Finance::ReceivableInvoice.exists?(created.id)
    actions = Finance::AuditEvent.where(user: @user).where(subject_type: %w[ReceivableInvoice ReceivablePayment]).pluck(:action)
    assert_equal %w[create create update update delete].sort, actions.sort
  end

  test "another person's invoice cannot be read, paid, written off, edited or deleted" do
    sign_in @user
    get finance_receivables_path # establishes the session cookie (a first-request 404 would not keep it)
    get edit_finance_receivable_invoice_path(@foreign)
    assert_response :not_found
    post payment_finance_receivable_invoice_path(@foreign), params: {payment: {amount: "1"}}
    assert_response :not_found
    post write_off_finance_receivable_invoice_path(@foreign), params: {confirm: "1"}
    assert_response :not_found
    patch finance_receivable_invoice_path(@foreign), params: {receivable_invoice: {amount: "1"}}
    assert_response :not_found
    delete finance_receivable_invoice_path(@foreign)
    assert_response :not_found
    @foreign.reload
    assert_equal ["open", BigDecimal(900)], [@foreign.status, @foreign.amount]
    assert_empty @foreign.payments
  end

  test "with the flag off every receivables route, the tabs' pages and the API answer 404 and the forecast page is unchanged" do
    sign_in @user
    get finance_forecast_path # establishes the session cookie (a first-request 404 would not keep it)
    stub_method(Finance::Receivables, :enabled?, false) do
      get "/app/receivables"
      assert_response :not_found
      get "/app/forecast/scenarios"
      assert_response :not_found
      post "/app/receivable_invoices", params: {receivable_invoice: {amount: "1"}}
      assert_response :not_found
      post "/app/receivable_invoices/#{@invoice.id}/write_off", params: {confirm: "1"}
      assert_response :not_found
      get "/api/client/v1/finance/receivables"
      assert_response :not_found
      get finance_forecast_path
      assert_response :success
      assert_select "#forecast-receivables-layer", count: 0
    end
    assert_equal "open", @invoice.reload.status
  end

  test "scenario analysis compares receivables scenarios on the adjusted forecast" do
    sign_in @user
    get finance_forecast_scenarios_path, params: {engine: "linear", days: 60, income_adjustment: 10, scenario: "all_on_time"}
    assert_response :success
    assert_select "#module-tabs a.is-active[href='#{finance_forecast_scenarios_path}']"
    Finance::Receivables::Scenarios::KEYS.each { |key| assert_select "#scenario-results tr[data-scenario='#{key}']" }
    assert_select "#scenario-top-risk", text: /Zephyr Synthetic Ltd/
    get finance_forecast_scenarios_path, params: {engine: "linear", income_adjustment: 5000}
    assert_response :unprocessable_entity
  end

  test "explanations use the template without consent and a mocked BAIE call with minimized data" do
    sign_in @user
    stub_method(Ai::Gateway, :complete, ->(**) { flunk "no AI call without consent" }) do
      post explain_finance_receivables_path
    end
    assert_response :success
    assert_select "#receivables-explanation [data-source='template']"

    sent = nil
    stub_method(Finance::Receivables::Explainer, :available?, true) do
      stub_method(Ai::Gateway, :complete, ->(user:, request:, **) {
        sent = request
        MockResult.new("MOCKED: I1 is overdue; consider a reminder.", "BillieWeather AI (mocked)")
      }) do
        post explain_finance_receivables_path, params: {consent: "1"}, as: :json
      end
    end
    assert_response :success
    assert_equal "ai", response.parsed_body["source"]
    assert_equal Ai::Tasks::INSIGHTS, sent.task
    payload = sent.messages.first[:content]
    assert_includes payload, "\"ref\":\"I1\""
    assert_no_match(/Zephyr|INV-7|#{@invoice.id}\b/, payload.sub(/"days_overdue":\d+/, ""))

    stub_method(Finance::Receivables::Explainer, :available?, true) do
      stub_method(Ai::Gateway, :complete, ->(**) { raise Ai::Error, :quota }) do
        post explain_finance_receivables_path, params: {consent: "1"}, as: :json
      end
    end
    assert_equal "template", response.parsed_body["source"]
  end

  test "client API returns the same read-only contract for the bearer's own data" do
    get "/api/client/v1/finance/receivables"
    assert_response :unauthorized
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    auth = {"Authorization" => "Bearer #{response.parsed_body["token"]}"}
    get "/api/client/v1/finance/receivables", headers: auth
    assert_response :success
    body = response.parsed_body
    assert_equal "baseline-heuristic-v1", body.dig("model", "name")
    assert_equal false, body.dig("model", "calibrated")
    assert_equal [@invoice.id], body["invoices"].map { |row| row["id"] }
    assert_equal "500.00", body.dig("totals", "total_receivables")
  end
end
