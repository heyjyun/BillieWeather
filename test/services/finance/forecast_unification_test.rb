require "test_helper"
require_relative "../../support/billie_method_stub"

# Finance::CashFlowForecast is the one forecasting method. These reconcile every other surface that
# shows a forecast of the same balance against it, and pin the double-counting rules it applies.
class Finance::ForecastUnificationTest < ActiveSupport::TestCase
  include BillieMethodStub

  setup do
    @user = create(:user)
    @profile = Finance::Profile.create!(user: @user, current_balance: "1000")
    @today = @user.finance_today
    @checking = account("Checking", "checking", "USD")
  end

  test "the Overview tile on the whole ledger is the Forecast page's own projection, as movements" do
    rent = rule(kind: "expense", amount: "100", account: @checking, start_on: @today - 25)
    post_occurrence(rent, @today - 25, "100")
    entry("income", "300", @checking, @today - 20)
    entry("expense", "100", @checking, @today - 5)
    entry("expense", "50", @checking, @today)

    page = Finance::CashFlowForecast.new(user: @user, days: 90, fold_expected_collections: true).to_h(sync_balance: false)
    opening = page[:points].first[:balance]
    expected = page[:points].map { |p| {date: p[:date], balance: ((p[:balance] - opening) * 100).round.to_i} }

    assert_equal expected, overview.forecast
    # The posted rent is real history but not part of the average (it is re-added from its schedule).
    assert_equal 21, page[:history_days]
  end

  test "a recurring bill already posted is projected once, on its date, never also smoothed into the average" do
    rent = rule(kind: "expense", amount: "100", account: @checking, start_on: @today - 25)
    post_occurrence(rent, @today - 25, "100")
    entry("income", "210", @checking, @today - 20)
    entry("expense", "1", @checking, @today - 7)
    entry("expense", "1", @checking, @today)

    points = overview.forecast.index_by { |p| p[:date] }
    due = Finance::Domain.next_occurrence(rent.start_on, @today, rent.frequency, rent.interval)
    daily_cents = 20_800 / 21.0
    assert_in_delta (daily_cents * (due - @today).to_i - 10_000), points[due][:balance], 1
    assert_in_delta (daily_cents * (due - 1 - @today).to_i), points[due - 1][:balance], 1
  end

  test "an account slice uses only that account's history and recurring rules, with the same exclusions" do
    savings = account("Savings", "savings", "USD")
    rule(kind: "expense", amount: "100", account: @checking, start_on: @today + 5)
    rule(kind: "expense", amount: "40", account: savings, start_on: @today + 3)
    entry("income", "300", @checking, @today - 20)
    entry("expense", "60", @checking, @today - 7)
    entry("expense", "30", @checking, @today)
    entry("expense", "999", savings, @today - 10)

    points = overview(account: @checking).forecast.index_by { |p| p[:date] }
    assert_equal 1000 * 4, points[@today + 4][:balance] # 210 / 21 days = 10.00 a day
    assert_equal 1000 * 5 - 10_000, points[@today + 5][:balance]
    assert_equal 1000 * 90 - 10_000 * 3, points[@today + 90][:balance]
  end

  test "a currency slice of a multi-currency ledger projects that currency's own rules, unconverted" do
    euro = account("Euro wallet", "cash", "EUR")
    rule(kind: "expense", amount: "50", account: euro, start_on: @today + 2)
    rule(kind: "expense", amount: "100", account: @checking, start_on: @today + 2)
    entry("income", "210", euro, @today - 20)
    entry("expense", "1", euro, @today - 7)
    entry("expense", "1", euro, @today)

    points = overview(currency: "EUR").forecast.index_by { |p| p[:date] }
    daily_cents = 20_800 / 21.0
    assert_in_delta daily_cents * 2 - 5_000, points[@today + 2][:balance], 1
  end

  test "a recurring rule on an account with no currency of its own is projected in the ledger's currency" do
    # Manual accounts get the ledger's currency on create; imported and older accounts may have none.
    wallet = account("Wallet", "cash", "USD")
    wallet.update_column(:currency, nil)
    rule(kind: "expense", amount: "100", account: wallet, start_on: @today + 5)
    result = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
    assert_equal 0, result[:unvalued_recurring_rules]
    assert_equal BigDecimal(900), result[:points].find { |p| p[:date] == @today + 5 }[:balance]
  end

  test "too little recent history still shows no line rather than a guess" do
    entry("income", "300", @checking, @today - 2)
    entry("expense", "10", @checking, @today)
    assert_equal [], overview.forecast
  end

  test "Ask Billie, BillieCommand and Next Step quote the Forecast page's own projection, engine included" do
    entry("income", "300", @checking, @today - 20)
    entry("expense", "100", @checking, @today - 5)
    entry("expense", "50", @checking, @today)
    # A deterministic stand-in for a Prophet fit, so the default engine is actually exercised here.
    fit = Object.new
    fit.define_singleton_method(:call) do
      (1..Finance::ProphetProjector::MAX_HORIZON).map do |n|
        Finance::ProphetProjector::Day.new(date: Date.current + n, income: 50, income_lower: 40, income_upper: 60, expenses: 10, expenses_lower: 5, expenses_upper: 15)
      end
    end
    previous_engine = ENV.delete("FORECAST_ENGINE") # the shipped default (prophet), whatever this shell sets
    stub_method(Finance::ProphetProjector, :eligible?, true) do
      stub_method(Finance::ProphetProjector, :new, ->(**) { fit }) do
        page = Finance::CashFlowForecast.new(user: @user, days: 30, fold_expected_collections: true).to_h(sync_balance: false)
        assert_equal :prophet, page[:method]

        ask = Ai::FinancialReads.new(@user).call("billie_forecast", {"days" => 30})[:data]
        assert_equal page.slice(:method, :projected_balance, :daily_income, :daily_expenses), ask.slice(:method, :projected_balance, :daily_income, :daily_expenses)

        step = Struct.new(:params).new({"days" => 30})
        card = BillieCommand::Handlers::ForecastRun.new(user: @user, context: nil, resolver: nil, urls: ->(*) { "/" }).run(step).card
        assert_equal "prophet", card[:method]
        assert_equal page[:points].min_by { |p| p[:balance] }[:date].iso8601, card[:lowest][:date]
      end
    end
  ensure
    previous_engine.nil? ? ENV.delete("FORECAST_ENGINE") : ENV["FORECAST_ENGINE"] = previous_engine
  end

  private

  def overview(account: nil, currency: "USD")
    accounts = @user.finance_bank_accounts.ordered.to_a
    Finance::OverviewData.new(user: @user, profile: @profile, accounts: accounts, account: account, currency: currency, period: nil, today: @today)
  end

  def account(name, type, currency)
    Finance::BankAccount.create!(user: @user, manual: true, name: name, account_type: type, currency: currency)
  end

  def rule(kind:, amount:, account:, start_on:)
    Finance::RecurringRule.create!(user: @user, name: "R#{amount}", frequency: "monthly", interval: 1, start_on: start_on,
      template: {"kind" => kind, "amount" => amount, "account_id" => account.id.to_s})
  end

  def entry(kind, amount, account, booked_on)
    Finance::Ledger.new(@user).create(kind: kind, amount: amount, account_id: account.id, booked_on: booked_on, description: "#{kind} #{amount}")
  end

  def post_occurrence(rule, date, amount)
    Finance::Ledger.new(@user).create(kind: "expense", amount: amount, account_id: rule.template["account_id"].to_i, booked_on: date,
      description: "Rent", actor: "recurring", origin: "recurring", recurring: [rule, date])
    rule.update_columns(next_on: Finance::Domain.next_occurrence(rule.start_on, date, rule.frequency, rule.interval))
  end
end
