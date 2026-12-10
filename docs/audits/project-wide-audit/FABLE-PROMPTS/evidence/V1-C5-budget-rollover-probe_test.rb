require "test_helper"

class V1C5Test < ActiveSupport::TestCase
  test "probe" do
    user = create(:onboarded_user, usage_region: "US")
    today = user.finance_today
    acct = Finance::BankAccount.create!(user: user, identity_key: SecureRandom.hex(32), bank_name: "Synthetic Bank", name: "Checking", currency: "USD", last4: "1234", kind: "cash")
    budget = user.finance_budgets.create!(period: "month", amount: 500, alert_percent: 80)
    budget.update_columns(rollover_policy: {"mode" => "surplus"}) if budget.has_attribute?(:rollover_policy)
    tree = Finance::CategoryTree.new(user)
    month_start = Finance::Book.default_for(user).month_start_day
    window = budget.status_on(today, month_start: month_start, tree: tree)
    prev_to = window[:from] - 1
    prev_from = prev_to.beginning_of_month
    Finance::BudgetPeriod.create!(budget: budget, user: user, starts_on: prev_from, ends_on: prev_to, planned_amount: 500, carried_in: 0, spent: 400,
      carry_out: 100, currency: "USD", unconverted_count: 0, status: "closed", closed_at: Time.current, overrides: {})
    Finance::Transaction.create!(user: user, bank_account: acct, entry_origin: "manual", kind: "expense", amount: -550,
      booked_on: window[:from], description: "Synthetic", category: "Food & dining", category_source: "user")
    s = budget.reload.status_on(today, month_start: month_start, tree: tree)
    m = budget.method_status(today, month_start: month_start, tree: tree)
    h = Finance::BudgetHistory.new(user, today: today).current(budget)
    puts "\nstatus_on: #{s.slice(:spent, :remaining, :state, :status, :percent, :level).inspect} keys=#{s.keys.inspect}"
    puts "method_status: #{m.slice(:level, :limit, :actual, :remaining, :available).inspect}"
    puts "history.current: available=#{h[:available].to_s} carried_in=#{h[:carried_in].to_s} spent=#{h[:spent].to_s}"
    due = Finance::BudgetNotifications.due({budget_id: budget.id, status: budget.status, window: {from: h[:from], to: h[:to]}, today: today,
      available: h[:available], spent: h[:spent], projected_spent: nil, upcoming_recurring: [], goal: nil}, nil, [])
    puts "notifications due: #{due.map { |d| d[:kind] }.inspect}"
  end
end
