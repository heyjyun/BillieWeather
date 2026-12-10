require "test_helper"

class Finance::ForecastControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user)
    Finance::Profile.create!(user: @user, current_balance: "1000")
    sign_in @user
  end

  test "viewing the forecast captures a snapshot and shows the feedback prompt" do
    get finance_forecast_path(days: 30, engine: "linear")
    assert_response :success
    assert_equal 1, Finance::ForecastSnapshot.for_user(@user).count
    assert_select "#forecast-feedback"
  end

  test "viewing the same forecast again the same day reuses the snapshot" do
    get finance_forecast_path(days: 30, engine: "linear")
    get finance_forecast_path(days: 30, engine: "linear")
    assert_equal 1, Finance::ForecastSnapshot.for_user(@user).count
  end

  test "an invalid scenario falls back without creating a snapshot" do
    get finance_forecast_path(days: 9999)
    assert_response :unprocessable_entity
    assert_equal 0, Finance::ForecastSnapshot.for_user(@user).count
  end

  test "the receivables layer starts from a projection without expected collections" do
    today = @user.finance_today
    customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme")
    3.times do |index|
      received = today - 80 + index * 30
      invoice = Finance::ReceivableInvoice.create!(user: @user, customer: customer, amount: 3000,
        currency: "USD", issued_on: received - 20, due_on: received)
      invoice.record_payment!(amount: 3000, received_on: received)
    end
    Finance::ReceivableInvoice.create!(user: @user, customer: customer, amount: 3000,
      currency: "USD", issued_on: today - 10, due_on: today + 10)

    base = Finance::CashFlowForecast.new(user: @user, days: 30, engine: "linear").to_h
    analysis = Finance::Receivables::Analysis.new(user: @user).to_h
    expected = Finance::Receivables::ForecastLayer.call(forecast: base, analysis: analysis)
    assert_operator expected[:projected_risk_adjusted], :>, base[:projected_balance]

    get finance_forecast_path(days: 30, engine: "linear")

    assert_response :success
    assert_operator Finance::ForecastSnapshot.for_user(@user).sole.projected_ending_balance, :>, base[:projected_balance]
    assert_select "#forecast-risk-adjusted", text: ApplicationController.helpers.finance_money(expected[:projected_risk_adjusted], "USD")
  end

  # Data Loop B: a recurring rule's future occurrence becomes a confirmable assumption on the same view.
  test "viewing the forecast builds assumptions for upcoming recurring occurrences" do
    checking = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    Finance::RecurringRule.create!(user: @user, name: "Rent", frequency: "monthly", start_on: @user.finance_today + 3,
      template: {"kind" => "expense", "amount" => "100", "account_id" => checking.id.to_s})
    get finance_forecast_path(days: 30, engine: "linear")
    assert_response :success
    assumption = Finance::ForecastAssumption.for_user(@user).sole
    assert_equal "recurring_occurrence", assumption.kind
    assert_select "#forecast-assumptions"
  end
end
