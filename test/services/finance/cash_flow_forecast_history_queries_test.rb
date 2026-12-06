require "test_helper"

# CashFlowForecast#history_dates replaces four separate MIN/MAX queries with one aggregate. These tests
# compare it with those four queries (written out here exactly as they were) on data that separates
# every filter: recurring-posted rows, loan repayment entries, rows older than 90 days, future rows,
# excluded rows and another person's rows.
class Finance::CashFlowForecastHistoryQueriesTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, current_balance: "1000")
    @statement = Finance::Statement.create!(user: @user, filename: "t.csv", currency: "USD", sha256: "b" * 64, transaction_count: 1)
    @today = @user.finance_today
    @account = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    @rule = Finance::RecurringRule.create!(user: @user, name: "R", frequency: "monthly", interval: 1, start_on: @today - 200,
      template: {"kind" => "expense", "amount" => "10", "account_id" => @account.id.to_s})
  end

  def row(date, **attributes)
    Finance::Transaction.create!({user: @user, statement: @statement, booked_on: date, description: "T", amount: "-10", category: "Groceries"}.merge(attributes))
  end

  def separate(forecast, loan_ids)
    ledger = Finance::Transaction.where(user_id: @user.id)
    base = ->(scope) { loan_ids.empty? ? scope : scope.where.not(id: loan_ids) }
    [
      base.call(ledger.included.where(booked_on: (@today - 89)..@today, recurring_rule_id: nil)).minimum(:booked_on),
      base.call(ledger.included.where(booked_on: ..@today, recurring_rule_id: nil)).maximum(:booked_on),
      ledger.included.where(booked_on: ..@today).maximum(:booked_on),
      ledger.included.where(booked_on: (@today - 89)..@today).minimum(:booked_on)
    ]
  end

  def combined(loan_ids)
    forecast = Finance::CashFlowForecast.new(user: @user)
    forecast.instance_variable_set(:@loan_payment_ids, loan_ids)
    [forecast, forecast.send(:history_dates, @today)]
  end

  def assert_same_dates(loan_ids = [])
    forecast, dates = combined(loan_ids)
    assert_equal separate(forecast, loan_ids), dates
    dates
  end

  test "no rows at all" do
    assert_equal [nil, nil, nil, nil], assert_same_dates
  end

  test "every filter is applied to the right date" do
    row(@today - 120)
    row(@today - 2, recurring_rule_id: @rule.id)
    row(@today - 95, recurring_rule_id: @rule.id)
    loan_a = row(@today - 80)
    loan_b = row(@today - 1)
    row(@today - 30)
    row(@today + 3)
    row(@today - 85, excluded: true)
    other = create(:user)
    other_statement = Finance::Statement.create!(user: other, filename: "o.csv", currency: "USD", sha256: "c" * 64, transaction_count: 1)
    Finance::Transaction.create!(user: other, statement: other_statement, booked_on: @today - 88, description: "O", amount: "-1", category: "Groceries")
    dates = assert_same_dates([loan_a.id, loan_b.id])
    assert_equal [@today - 30, @today - 30, @today - 1, @today - 80], dates
    assert_equal [@today - 80, @today - 1, @today - 1, @today - 80], assert_same_dates
  end

  test "stale history: nothing in the last 90 days" do
    row(@today - 200)
    row(@today - 150, recurring_rule_id: @rule.id)
    assert_equal [nil, @today - 200, @today - 150, nil], assert_same_dates
  end

  test "the forecast's history days use one aggregate instead of five MIN/MAX queries" do
    row(@today - 40)
    row(@today - 3)
    forecast = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear")
    queries = []
    callback = ->(*, payload) { queries << payload[:sql] if payload[:sql].match?(/\A\s*SELECT\s+(MIN|MAX)\(/i) }
    result = ActiveSupport::Notifications.subscribed(callback, "sql.active_record") { forecast.to_h }
    assert_equal 41, result[:history_days]
    assert_equal 1, queries.size, queries.join("\n")
  end

  test "multiple_units? from loaded accounts matches the SQL check, accounts without a currency included" do
    Finance::BankAccount.create!(user: @user, manual: true, name: "No currency", account_type: "savings")
    ["USD", "EUR", nil].each do |profile_currency|
      accounts = Finance::BankAccount.where(user_id: @user.id).to_a
      assert_equal Finance::CashFlowForecast.multiple_units?(@user, profile_currency),
        Finance::CashFlowForecast.multiple_units?(@user, profile_currency, accounts: accounts), profile_currency.inspect
    end
    Finance::BankAccount.create!(user: @user, manual: true, name: "Euro", account_type: "checking", currency: "EUR")
    accounts = Finance::BankAccount.where(user_id: @user.id).to_a
    assert Finance::CashFlowForecast.multiple_units?(@user, "USD", accounts: accounts)
    refute Finance::CashFlowForecast.multiple_units?(@user, "USD", accounts: accounts.reject { |a| a.currency == "EUR" })
  end

  test "one forecast run reads the bank accounts once" do
    row(@today - 3)
    loads = []
    callback = ->(*, payload) { loads << payload[:sql] if payload[:sql].start_with?(%(SELECT "finance_bank_accounts".* FROM)) }
    ActiveSupport::Notifications.subscribed(callback, "sql.active_record") { Finance::CashFlowForecast.new(user: @user, engine: "linear").to_h }
    assert_equal 1, loads.size, loads.join("\n")
  end
end
