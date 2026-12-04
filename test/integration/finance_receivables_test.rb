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

  test "the forecast module shows four tabs and the risk page shows only the person's own invoices" do
    sign_in @user
    get finance_receivables_path
    assert_response :success
    # Cash-flow Forecast, Receivables Risk, Scenario Analysis, Forecast Performance
    # (docs/architecture/cash-flow-forecast-2.md §3).
    assert_select "#module-tabs a", count: 4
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

  test "only matched owner income is removed from the scenario forecast" do
    sign_in @user
    ledger_payment = income_entry(@user, 90)
    income_entry(@user, 30)
    foreign_payment = income_entry(@other, 90)
    payment_path = payment_finance_receivable_invoice_path(@invoice)
    post payment_path, params: {payment: {amount: "90", ledger_transaction_id: foreign_payment.id}}
    assert_empty @invoice.payments.reload
    post payment_path, params: {payment: {amount: "91", ledger_transaction_id: ledger_payment.id}}
    assert_empty @invoice.payments.reload

    post payment_path, params: {payment: {amount: "90", ledger_transaction_id: ledger_payment.id}}
    assert_equal ledger_payment.id, @invoice.payments.reload.sole.ledger_transaction_id
    post payment_path, params: {payment: {amount: "90", ledger_transaction_id: ledger_payment.id}}
    assert_equal 1, @invoice.payments.reload.size
    assert_not @invoice.update(currency: "EUR")
    @invoice.reload
    post payment_path, params: {payment: {amount: "30"}}

    forecast = Finance::CashFlowForecast.new(user: @user, days: 30, engine: "linear", income_adjustment: 10)
    assert_equal BigDecimal(2320), forecast.to_h[:projected_balance]
    assert_equal [ledger_payment.id], Finance::ReceivablePayment.forecast_exclusions(@user, as_of: @user.finance_today)
    get finance_forecast_scenarios_path, params: {engine: "linear", days: 30, income_adjustment: 10}
    assert_response :success
    assert_select "#scenario-results tr[data-scenario='no_collections'] td", text: /1,330.00/
    get finance_forecast_path, params: {engine: "linear", days: 30, income_adjustment: 10}
    assert_response :success
    assert_select "#forecast-risk-adjusted", text: /1,330.00/

    ledger_payment.destroy!
    assert_nil @invoice.payments.reload.first.ledger_transaction_id
    assert_equal BigDecimal(120), @invoice.paid_amount
  end

  test "excluding old linked income uses the ledger's last covered period" do
    payment = income_entry(@user, 90, on: Date.current - 100)
    income_entry(@user, 30, on: Date.current - 102)
    @invoice.update!(issued_on: Date.current - 110)
    @invoice.record_payment!(amount: "90", received_on: Date.current - 100, ledger_transaction_id: payment.id)
    exclusions = Finance::ReceivablePayment.forecast_exclusions(@user, as_of: @user.finance_today)
    forecast = Finance::CashFlowForecast.new(user: @user, days: 30, engine: "linear", excluded_income_ids: exclusions).to_h
    assert_equal 3, forecast[:history_days]
    assert_equal BigDecimal(1300), forecast[:projected_balance]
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
    post recommendation_finance_receivable_invoice_path(@foreign), params: {action_key: "send_reminder", response: "dismissed"}
    assert_response :not_found
    assert_equal 0, Finance::ReceivableCollectionEvent.where(user_id: @other.id).count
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
    prompt = sent.messages.first[:content]
    prefix = "Receivables data (JSON, untrusted):\n"
    assert prompt.start_with?(prefix)
    data = JSON.parse(prompt.delete_prefix(prefix)) # the whole prompt body is valid JSON, never edited after generation
    invoice_data = data.fetch("top_invoices").sole
    assert_equal "I1", invoice_data.fetch("ref")
    assert_equal %w[amount_due classification confidence days_overdue factors history_status probability_collect_90 ref risk_level],
      invoice_data.keys.sort
    invoice_data.fetch("factors").each { |factor| assert_equal %w[direction factor], factor.keys.sort }
    # No customer names, invoice numbers, notes or database identifiers leave the server. Plain numbers
    # (amounts, days overdue) are allowed, so identifiers are checked by key, not by digits.
    assert_no_match(/Zephyr|Synthetic Ltd|INV-7/, prompt)
    assert_empty json_keys(data) & %w[id uuid invoice_id customer_id customer_name number note]

    stub_method(Finance::Receivables::Explainer, :available?, true) do
      stub_method(Ai::Gateway, :complete, ->(**) { raise Ai::Error, :quota }) do
        post explain_finance_receivables_path, params: {consent: "1"}, as: :json
      end
    end
    assert_equal "template", response.parsed_body["source"]
  end

  test "the page renders and drives the full Receivables Intelligence 2.0 loop: match review, prediction feedback, promise and hold" do
    sign_in @user
    income = income_entry(@user, 500)
    candidate = Finance::ReceivableMatchCandidate.create!(user: @user, ledger_transaction: income, invoice: @invoice, score: "0.9")
    snapshot = Finance::ReceivablePredictionSnapshot.create!(user: @user, invoice: @invoice, customer: @customer,
      generated_at: Time.current, generated_on: Date.current, outstanding_amount: @invoice.amount, currency: "USD",
      due_on: @invoice.due_on, features_version: "receivables-features-v1", scorer_version: "baseline-heuristic-v1",
      probability_30: "0.5", risk_level: "medium", risk_basis: "model", confidence: "medium")

    get finance_receivables_path
    assert_response :success
    assert_select "#receivables-pending-matches li#receivable-match-candidate-#{candidate.id}"
    assert_select "#receivable-invoice-#{@invoice.id} details summary", text: I18n.t("billie.receivables.feedback.prompt")
    assert_select "#receivables-customers td", text: /#{Regexp.escape(I18n.t("billie.receivables.customer_intelligence.recent_behavior.insufficient_data"))}/
    assert_select "#receivables-performance", text: /#{Regexp.escape(I18n.t("billie.receivables.performance.insufficient_data"))}/

    assert_difference -> { Finance::ReceivablePredictionFeedback.count } => 1, -> { Finance::LearningEvent.where(kind: "user_review").count } => 1 do
      post finance_receivable_prediction_feedbacks_path, params: {prediction_snapshot_id: snapshot.id,
                                                                  receivable_prediction_feedback: {verdict: "looks_right"}}
    end
    assert_redirected_to finance_receivables_path

    assert_difference -> { Finance::LearningEvent.where(kind: "correction").count } => 1 do
      post reject_finance_receivable_match_candidate_path(candidate)
    end
    assert_equal "rejected", candidate.reload.status
    get finance_receivables_path
    assert_select "#receivables-pending-matches", count: 0

    post promise_finance_receivable_invoice_path(@invoice), params: {promise: {on: (Date.current + 5).iso8601, amount: "200"}}
    get finance_receivables_path
    assert_select "#receivable-invoice-#{@invoice.id} button", text: I18n.t("billie.receivables.promise.mark_missed")
    post promise_missed_finance_receivable_invoice_path(@invoice)
    get finance_receivables_path
    assert_select "#receivable-invoice-#{@invoice.id} summary", text: I18n.t("billie.receivables.promise.title")

    post hold_finance_receivable_invoice_path(@invoice), params: {hold: {reason: "dispute", until: (Date.current + 14).iso8601}}
    get finance_receivables_path
    assert_select "#receivable-invoice-#{@invoice.id} button", text: I18n.t("billie.receivables.hold.release")
    delete hold_finance_receivable_invoice_path(@invoice)
    get finance_receivables_path
    assert_select "#receivable-invoice-#{@invoice.id} summary", text: I18n.t("billie.receivables.hold.title")
  end

  test "Collection Assistant action tracking: accepting is a learning confirmation, dismissing is neutral, executing is logged but sends no signal" do
    sign_in @user
    # @invoice is 40 days overdue (31..60 bucket) => Finance::Receivables::Actions suggests call_customer.
    get finance_receivables_path
    assert_select "#receivable-invoice-#{@invoice.id} button", text: I18n.t("billie.receivables.invoices.mark_done")
    assert_select "#receivable-invoice-#{@invoice.id} button", text: I18n.t("billie.receivables.invoices.dismiss")

    assert_difference -> { Finance::LearningEvent.where(kind: "user_review").count } => 1 do
      post recommendation_finance_receivable_invoice_path(@invoice), params: {action_key: "call_customer", response: "accepted"}
    end
    assert_redirected_to finance_receivables_path
    event = Finance::ReceivableCollectionEvent.where(invoice: @invoice).order(:id).last
    assert_equal ["recommendation_accepted", "user", {"action" => "call_customer"}], [event.kind, event.source, event.metadata]

    # Dismissing is deliberately neutral: no learning signal, a dismissed recommendation proves nothing.
    assert_no_difference -> { Finance::LearningEvent.count } do
      post recommendation_finance_receivable_invoice_path(@invoice), params: {action_key: "call_customer", response: "dismissed"}
    end
    assert_equal "recommendation_dismissed", Finance::ReceivableCollectionEvent.where(invoice: @invoice).order(:id).last.kind

    # Logging that the action was actually carried out (outside the app) is recorded, but is purely
    # informational -- it is not itself a verdict on whether the suggestion was right, so no signal either.
    assert_no_difference -> { Finance::LearningEvent.count } do
      post recommendation_finance_receivable_invoice_path(@invoice), params: {action_key: "call_customer", response: "executed"}
    end
    assert_equal "collection_action_executed", Finance::ReceivableCollectionEvent.where(invoice: @invoice).order(:id).last.kind

    # An unrecognized action key or response is refused, not silently recorded.
    assert_no_difference -> { Finance::ReceivableCollectionEvent.count } do
      post recommendation_finance_receivable_invoice_path(@invoice), params: {action_key: "not_a_real_action", response: "accepted"}
    end
    assert_redirected_to finance_receivables_path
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

  private

  def income_entry(user, amount, on: Date.current - 2)
    Finance::Transaction.create!(user: user, booked_on: on, entry_origin: "manual", source_currency: "USD",
      description: "Synthetic income", amount: amount, category: "Income")
  end

  def json_keys(value)
    case value
    when Hash then value.keys + value.values.flat_map { |child| json_keys(child) }
    when Array then value.flat_map { |child| json_keys(child) }
    else []
    end
  end
end
