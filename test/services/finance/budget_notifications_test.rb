require "test_helper"

# Mirrors packages/finance-core/test/budgetNotifications.test.ts: same kinds, defaults and dedupe keys.
class Finance::BudgetNotificationsTest < ActiveSupport::TestCase
  N = Finance::BudgetNotifications
  BASE = {budget_id: 7, status: "active", window: {from: Date.new(2026, 12, 1), to: Date.new(2026, 12, 31)}, today: Date.new(2026, 12, 15), available: 500, spent: 0}.freeze

  test "approaching, over and forecast-over once per period, with the TypeScript dedupe keys" do
    first = N.due(BASE.merge(spent: 410, projected_spent: 800))
    assert_equal %w[approaching_limit forecast_over], first.map { |n| n[:kind] }
    assert_equal "budget:7:2026-12-01..2026-12-31:approaching_limit:80", first.first[:dedupe_key]
    sent = first.map { |n| n[:dedupe_key] }
    assert_equal [], N.due(BASE.merge(spent: 420, projected_spent: 810), nil, sent)
    over = N.due(BASE.merge(spent: 520), nil, sent)
    assert_equal [["over_limit", 20.to_d]], over.map { |n| [n[:kind], n[:amount]] }
    assert_equal [], N.due(BASE.merge(spent: 600), nil, sent + over.map { |n| n[:dedupe_key] })
  end

  test "never for non-active budgets; preferences are optional and validated" do
    %w[draft scheduled paused completed archived].each { |status| assert_equal [], N.due(BASE.merge(status: status, spent: 900)) }
    assert_equal [], N.due(BASE.merge(spent: 900), {enabled: false})
    assert_equal [90], N.due(BASE.merge(spent: 460), {approachingThresholds: [50, 80, 90]}).map { |n| n[:threshold] }
    assert_equal [], N.problems({approaching_thresholds: [80, 95]})
    assert_equal ["threshold_invalid"], N.problems({approaching_thresholds: [0]})
    assert_equal ["kind_invalid"], N.problems({kinds: {"spam" => true}})
    assert_equal false, N.automation(nil)["auto_renew"]
  end

  test "deadlines, milestones, shortfalls and period review" do
    due = N.due(BASE.merge(today: Date.new(2026, 12, 29), spent: 1, goal: {target: 1000, current: 520, target_date: Date.new(2027, 6, 30)}, funding_shortfall: 30,
      upcoming_recurring: [{id: "r1", date: Date.new(2026, 12, 31), amount: 15}]), {kinds: {"recurring_upcoming" => true}})
    assert_equal ["budget:7:deadline:2026-12-31", "budget:7:recurring:r1:2026-12-31", "budget:7:milestone:50", "budget:7:2026-12-01..2026-12-31:funding_shortfall"], due.map { |n| n[:dedupe_key] }
    review = N.due(BASE.merge(window: {from: Date.new(2026, 11, 1), to: Date.new(2026, 11, 30)}, today: Date.new(2026, 12, 1), spent: 1))
    assert_equal %w[period_review], review.map { |n| n[:kind] }
  end

  test "evaluate stores each event once" do
    skip "needs finance_budget_notifications from docs/handoff/budget-engine/migrations" unless Finance::BudgetNotification.available?
    user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    cash = user.finance_bank_accounts.create!(name: "Cash", custom_name: "Cash", account_type: "checking", currency: "USD",
      opening_balance: 0, opening_balance_on: Date.new(2026, 1, 1), include_in_net_worth: true, manual: true)
    Finance::Transaction.create!(user: user, bank_account: cash, entry_origin: "manual", kind: "expense", amount: -120, booked_on: Date.new(2026, 12, 2),
      description: "Synthetic", original_description: "Synthetic", category: "Food & dining", category_source: "user")
    budget = user.finance_budgets.create!(period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    service = N.new(user, today: Date.new(2026, 12, 10))
    assert_equal %w[over_limit], service.evaluate(budget).map(&:kind)
    assert_equal [], service.evaluate(budget)
    assert_equal 1, Finance::BudgetNotification.where(budget: budget).count
    budget.update!(status: "paused")
    assert_equal [], N.new(user, today: Date.new(2026, 12, 11)).evaluate(budget)
  end
end
