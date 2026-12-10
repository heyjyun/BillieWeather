require "test_helper"

# PWA-052 (audit A04c-07): a legacy category budget's status (Budget#spending_scope) matched the category with exact
# case, while BudgetHistory#measure (BudgetScopes, LOWER(category)) matches it case-insensitively, so the same budget
# reported different spending on the budgets page and in its period history.
class Finance::BudgetLegacyCaseTest < ActiveSupport::TestCase
  test "a legacy category budget's status and history count a differently-cased transaction category alike" do
    user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    cash = user.finance_bank_accounts.create!(name: "Cash", custom_name: "Cash", account_type: "checking", currency: "USD",
      opening_balance: 0, opening_balance_on: Date.new(2026, 1, 1), include_in_net_worth: true, manual: true)
    rows = [-60, -25].map do |amount|
      Finance::Transaction.create!(user: user, bank_account: cash, entry_origin: "manual", kind: "expense", amount: amount, booked_on: Date.new(2026, 12, 2),
        description: "Synthetic", original_description: "Synthetic", category: "Food & dining", category_source: "user")
    end
    # Validated writes always store the category's exact name; a bulk write that skips validation (the import path
    # uses insert_all!) can store a differently-cased one. Simulated here without validation.
    rows.last.update_columns(category: "food & dining")
    budget = user.finance_budgets.create!(period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    on = Date.new(2026, 12, 16)
    tree = Finance::CategoryTree.new(user)
    history = Finance::BudgetHistory.new(user, today: on, tree: tree).current(budget)
    status = budget.status_on(on, month_start: Finance::Book.default_for(user).month_start_day, tree: tree)
    assert_equal 85.to_d, history[:spent]
    assert_equal history[:spent], status[:spent]
  end

  # Review of PWA-052: Actuals grouped by stored category and compared exact-case, so the same oddly-cased row that
  # now counts as spending showed as "unplanned" on method/envelope budgets.
  test "an oddly-cased category row belongs to its planned category, not to unplanned" do
    user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    cash = user.finance_bank_accounts.create!(name: "Cash", custom_name: "Cash", account_type: "checking", currency: "USD",
      opening_balance: 0, opening_balance_on: Date.new(2026, 1, 1), include_in_net_worth: true, manual: true)
    row = Finance::Transaction.create!(user: user, bank_account: cash, entry_origin: "manual", kind: "expense", amount: -25, booked_on: Date.new(2026, 12, 2),
      description: "Synthetic", original_description: "Synthetic", category: "Food & dining", category_source: "user")
    row.update_columns(category: "food & dining")
    budget = user.finance_budgets.create!(period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    tree = Finance::CategoryTree.new(user)
    actuals = Finance::Budget::Actuals.new(budget, Date.new(2026, 12, 1), Date.new(2026, 12, 31), tree, Date.new(2026, 12, 16))
    assert_equal 25.to_d, actuals.subtree("Food & dining")
    assert_equal 0.to_d, actuals.unplanned(["Food & dining"])
  end
end
