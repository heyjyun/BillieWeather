require "test_helper"

class Finance::RecurringSummaryTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, current_balance: "1000")
    @usd = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    @eur = Finance::BankAccount.create!(user: @user, manual: true, name: "Euro wallet", account_type: "cash", currency: "EUR")
    @savings = Finance::BankAccount.create!(user: @user, manual: true, name: "Savings", account_type: "savings", currency: "USD")
    Finance::Fx::Store.new.save(
      Finance::Fx::Snapshot.new(base: "USD", effective_on: @user.finance_today, rates: {"USD" => "1", "EUR" => "0.8"},
        provider: "Test", fetched_at: Time.current.iso8601),
      synchronized_at: Time.current
    )
  end

  def rule(kind:, amount:, account:, start_on:, frequency: "monthly", interval: 1, end_on: nil, to_account: nil, paused: false, template: {})
    Finance::RecurringRule.create!(user: @user, name: "R", frequency: frequency, interval: interval, start_on: start_on, end_on: end_on, paused: paused,
      template: {"kind" => kind, "amount" => amount, "account_id" => account.id.to_s, "to_account_id" => to_account&.id&.to_s}.merge(template))
  end

  test "this_month totals a rule anchored inside the month and excludes a paused rule" do
    today = @user.finance_today
    rule(kind: "income", amount: "1000", account: @usd, start_on: Date.new(today.year, today.month, 1))
    rule(kind: "expense", amount: "50", account: @usd, start_on: Date.new(today.year, today.month, 1), paused: true)
    result = Finance::RecurringSummary.new(@user).call(period: "this_month")
    assert_equal "1000.00", result[:income][:total]
    assert_equal "0.00", result[:expenses][:total]
    assert_equal "1000.00", result[:net_cash_flow][:total]
    refute result[:income][:estimated]
  end

  test "a rule ending mid-period only counts the occurrences that actually fall before end_on" do
    today = @user.finance_today
    start = today - 20
    rule(kind: "expense", amount: "10", account: @usd, frequency: "weekly", interval: 1, start_on: start, end_on: today + 10)
    result = Finance::RecurringSummary.new(@user).call(period: "custom", from: start, to: today + 90)
    # weekly, clamped to end_on (today+10): start, +7, +14, +21, +28 = 5 occurrences, not the ~16 a full 110-day window would give.
    assert_equal "50.00", result[:expenses][:total]
  end

  test "transfers never count toward income, expenses or net_cash_flow" do
    today = @user.finance_today
    rule(kind: "transfer", amount: "200", account: @usd, to_account: @savings, start_on: today)
    rule(kind: "income", amount: "100", account: @usd, start_on: today)
    result = Finance::RecurringSummary.new(@user).call(period: "this_month")
    assert_equal "200.00", result[:transfers][:total]
    assert_equal "100.00", result[:income][:total]
    assert_equal "100.00", result[:net_cash_flow][:total]
  end

  test "cross-currency amounts are converted into the reporting currency" do
    today = @user.finance_today
    rule(kind: "expense", amount: "80", account: @eur, start_on: today)
    result = Finance::RecurringSummary.new(@user).call(period: "this_month")
    assert_equal "100.00", result[:expenses][:total] # 80 EUR / 0.8 = 100 USD
  end

  test "an unconvertible currency marks the bucket estimated instead of silently dropping or crashing" do
    today = @user.finance_today
    yen = Finance::BankAccount.create!(user: @user, manual: true, name: "Yen", account_type: "cash", currency: "JPY")
    rule(kind: "expense", amount: "1000", account: yen, start_on: today)
    result = Finance::RecurringSummary.new(@user).call(period: "this_month")
    assert result[:expenses][:estimated]
  end

  test "an unknown amount is excluded from the total (never coerced to zero) and marks the bucket estimated" do
    today = @user.finance_today
    rule(kind: "expense", amount: nil, account: @usd, start_on: today, template: {"amount_kind" => "unknown", "recording_method" => "forecast_only"})
    rule(kind: "expense", amount: "40", account: @usd, start_on: today)
    result = Finance::RecurringSummary.new(@user).call(period: "this_month")
    assert_equal "40.00", result[:expenses][:total]
    assert result[:expenses][:estimated]
  end

  test "an estimated amount uses the midpoint of its range and marks the bucket estimated" do
    today = @user.finance_today
    rule(kind: "expense", amount: "60", account: @usd, start_on: today,
      template: {"amount_kind" => "estimated", "estimated_min" => "50", "estimated_max" => "70"})
    result = Finance::RecurringSummary.new(@user).call(period: "this_month")
    assert_equal "60.00", result[:expenses][:total]
    assert result[:expenses][:estimated]
  end

  test "next_month, quarter and annual periods use the real window, not a flat multiplier" do
    today = @user.finance_today
    rule(kind: "income", amount: "100", account: @usd, frequency: "monthly", interval: 1, start_on: today)
    quarter = Finance::RecurringSummary.new(@user).call(period: "quarter")
    annual = Finance::RecurringSummary.new(@user).call(period: "annual")
    # today..+3 months inclusive of the anchor month covers 4 monthly occurrences; +12 months covers 13.
    assert_equal "400.00", quarter[:income][:total]
    assert_equal "1300.00", annual[:income][:total]
  end
end
