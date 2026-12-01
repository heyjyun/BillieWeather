require "test_helper"

# Rails runs in UTC. At 19:30 in Chicago on November 30 it is already December 1 in UTC, so anything that
# used Date.current showed tomorrow's date. Every person-facing "today" must be the person's own date.
class FinancePersonTodayTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  EVENING_IN_CHICAGO = Time.utc(2026, 12, 1, 1, 30) # 2026-11-30 19:30 America/Chicago
  PERSON_DAY = Date.new(2026, 11, 30)

  setup do
    travel_to EVENING_IN_CHICAGO
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
  end

  test "the person's date comes from their time zone, with Chicago as the fallback" do
    assert_equal Date.new(2026, 12, 1), Date.current, "the server's UTC date has already turned over"
    assert_equal PERSON_DAY, @user.finance_today
    assert_equal Date.new(2026, 12, 1), @user.finance_today(Time.utc(2026, 12, 1, 6, 0))
    @user.time_zone = "Tokyo"
    assert_equal Date.new(2026, 12, 1), @user.finance_today
    @user.time_zone = nil
    assert_equal PERSON_DAY, @user.finance_today
    @user.time_zone = "Not/AZone"
    assert_equal PERSON_DAY, @user.finance_today
  end

  test "typed balances, file names and defaults use the person's date in the evening" do
    sign_in @user
    patch finance_profile_path, params: {finance_profile: {current_balance: "2500.00", cash_on_hand: "40"}}
    profile = @user.reload.finance_profile
    assert_equal [PERSON_DAY, PERSON_DAY], [profile.balance_as_of, profile.cash_on_hand_on]

    get finance_transactions_path(format: :csv)
    assert_response :success
    assert_includes response.headers["Content-Disposition"], "billieweather-transactions-2026-11-30.csv"

    period = Finance::DashboardPeriod.new(preset: "all_time")
    assert_equal "billieweather-report-all-time-2026-11-30.xlsx", Finance::Report.new(user: @user, profile: profile, period: period).filename("xlsx")

    get sample_finance_statements_path(format: :csv)
    assert_response :success
    assert_includes response.body, (PERSON_DAY - 29).iso8601

    rule = Finance::RecurringRule.create!(user: @user, name: "Rent", frequency: "daily", interval: 1, start_on: PERSON_DAY - 1, template: {"kind" => "expense"})
    assert_equal [PERSON_DAY - 1, PERSON_DAY], rule.due_dates
    assert_equal [PERSON_DAY, PERSON_DAY + 1], rule.upcoming(2)

    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Wallet", account_type: "cash")
    entry = Finance::Ledger.new(@user).adjust_balance(account, "10")
    assert_equal PERSON_DAY, entry.booked_on

    forecast = Finance::CashFlowForecast.new(user: @user, engine: "linear").to_h
    assert_equal PERSON_DAY, forecast[:points].first[:date]
  end
end
