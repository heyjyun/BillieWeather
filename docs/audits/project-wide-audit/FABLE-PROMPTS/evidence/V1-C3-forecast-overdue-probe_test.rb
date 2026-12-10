require "test_helper"

class V1C3Test < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, current_balance: "1000")
  end

  def rule(kind:, amount:, account:, start_on:, to_account: nil, method:)
    Finance::RecurringRule.create!(user: @user, name: "R-#{method}", frequency: "monthly", interval: 1, start_on: start_on,
      template: {"kind" => kind, "amount" => amount, "account_id" => account.id.to_s, "to_account_id" => to_account&.id&.to_s, "recording_method" => method})
  end

  test "probe" do
    today = @user.finance_today
    checking = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    loan = Finance::BankAccount.create!(user: @user, manual: true, name: "Loan", account_type: "loan", currency: "USD")
    r1 = rule(kind: "transfer", amount: "100", account: checking, to_account: loan, start_on: today - 95, method: "forecast_only")
    r2 = rule(kind: "expense", amount: "10", account: checking, start_on: today - 95, method: "confirm_before_recording")
    r3 = rule(kind: "expense", amount: "1", account: checking, start_on: today - 95, method: "forecast_only")
    puts "\nRecurringPoster: #{Finance::RecurringPoster.call(user: @user, today: today).inspect}"
    [r1, r2, r3].each { |r| r.reload; puts "#{r.name} kind=#{r.kind} method=#{r.recording_method} next_on=#{r.next_on.inspect} due_dates=#{r.due_dates(today).map(&:to_s)}" }
    result = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
    puts "start balance=#{result[:points].first[:balance].to_s('F')} on #{result[:points].first[:date]} (entered 1000); last=#{result[:points].last[:balance].to_s('F')}"
  end
end
