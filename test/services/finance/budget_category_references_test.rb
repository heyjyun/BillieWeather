require "test_helper"

# NIGHTLY_REVIEW F4 (WS06): renaming, merging or removing a category keeps every budget pointing at the same
# spending, and never destroys a budget. The pure rewrite is replayed against the fixture shared with
# packages/finance-core/test/budgetCategoryRewrite.test.ts.
class Finance::BudgetCategoryReferencesTest < ActiveSupport::TestCase
  R = Finance::BudgetCategoryReferences
  FIXTURE = JSON.parse(Rails.root.join("packages/finance-core/fixtures/budget-category-rewrite.json").read)

  setup do
    @user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    @cash = @user.finance_bank_accounts.create!(name: "Cash", custom_name: "Cash", account_type: "checking", currency: "USD",
      opening_balance: 0, opening_balance_on: Date.new(2026, 1, 1), include_in_net_worth: true, manual: true)
    @dining = Finance::Category.create_for!(@user, name: "Fd06 Dining")
    @coffee = Finance::Category.create_for!(@user, name: "Fd06 Coffee", parent: @dining)
    @travel = Finance::Category.create_for!(@user, name: "Fd06 Travel")
    spend("Fd06 Dining", -40)
    spend("Fd06 Coffee", -15)
    spend("Fd06 Travel", -200)
    @on = Date.new(2026, 12, 16)
  end

  def spend(category, amount, on: Date.new(2026, 12, 5))
    Finance::Transaction.create!(user: @user, bank_account: @cash, entry_origin: "manual", kind: "expense", amount: amount, booked_on: on,
      description: "Synthetic", original_description: "Synthetic", category: category, category_source: "user")
  end

  def spent(budget)
    budget = Finance::Budget.find(budget.id)
    Finance::BudgetHistory.new(@user, today: @on).current(budget)[:spent]
  end

  test "shared fixture: scope and plan rewrites match the TypeScript twin" do
    FIXTURE.fetch("scopes").each do |c|
      assert_equal c.fetch("expected"), R.rewrite_scope(c.fetch("scope"), c.fetch("from"), c["to"], rename: c.fetch("rename")), c.fetch("name")
    end
    FIXTURE.fetch("archives").each do |c|
      assert_equal c.fetch("expected"), R.archive_scope?(c.fetch("scope"), c.fetch("from"), c.fetch("to"), rename: c.fetch("rename")), c.fetch("name")
    end
    FIXTURE.fetch("lines").each do |c|
      assert_equal c.fetch("expected"), R.rewrite_lines(c.fetch("lines"), c.fetch("from"), c["to"]), c.fetch("name")
    end
  end

  test "rename: a compound scope, its exclude side, allocation lines, percentage shares and personal templates follow the new name" do
    budget = @user.finance_budgets.create!(period: "month", amount: 300, name: "Eating out",
      scope_rules: {"match" => "all", "include" => {"categories" => ["Fd06 Dining"]}, "exclude" => {"categories" => ["fd06 coffee"]}},
      method_inputs: {"percentages" => {"Meals" => "50"}, "percentage_meta" => {"Meals" => {"category" => "Fd06 Dining", "group" => "wants"}}})
    line = budget.allocations.create!(label: "Meals", category: "Fd06 Dining", planned_amount: 100)
    legacy = @user.finance_budgets.create!(period: "year", category: "Fd06 Dining", amount: 900)
    template = Finance::BudgetTemplate.from_budget(legacy)
    template.name = "Dining template"
    template.save!
    old_style = Finance::BudgetTemplate.create!(user: @user, category: "custom", name: "Old style", recommended_method: "simple", recommended_period: "month",
      recommended_scope: {"scope" => "category:Fd06 Dining", "amount" => "100.0", "alert_percent" => 90})
    assert_equal 40.to_d, spent(budget)

    assert @dining.rename!("Fd06 Restaurants")
    assert @coffee.rename!("Fd06 Cafe")

    budget.reload
    assert_equal ["Fd06 Restaurants"], budget.scope_rules.dig("include", "categories")
    assert_equal ["Fd06 Cafe"], budget.scope_rules.dig("exclude", "categories")
    assert_equal 40.to_d, spent(budget), "the renamed scope still counts the same entries"
    assert_equal "Fd06 Restaurants", line.reload.category
    assert_equal "Fd06 Restaurants", budget.method_inputs.dig("percentage_meta", "Meals", "category")
    assert_equal "Fd06 Restaurants", legacy.reload.category
    assert_equal 55.to_d, spent(legacy)
    assert_not_includes template.reload.recommended_scope.to_json, "Fd06 Dining"
    assert_includes template.recommended_scope.to_json, "Fd06 Restaurants"
    assert_equal "category:Fd06 Restaurants", old_style.reload.recommended_scope["scope"]
  end

  test "rename keeps a category-method budget's line actuals" do
    budget = @user.finance_budgets.create!(period: "month", amount: 300, method: "category")
    budget.allocations.create!(label: "Meals", category: "Fd06 Dining", planned_amount: 100)
    actual = -> { Finance::Budget.find(budget.id).method_status(@on, month_start: 1, tree: Finance::CategoryTree.new(@user))[:lines].first[:actual].to_d }
    assert_equal 55.to_d, actual.call
    assert @dining.rename!("Fd06 Restaurants")
    assert_equal 55.to_d, actual.call
  end

  test "merge: scopes and lines follow the entries to the destination, and a line that would duplicate another is unlinked, not deleted" do
    budget = @user.finance_budgets.create!(period: "month", amount: 500,
      scope_rules: {"include" => {"categories" => ["Fd06 Coffee", "Fd06 Travel"]}})
    a = budget.allocations.create!(label: "Coffee", category: "Fd06 Coffee", planned_amount: 50, position: 0)
    b = budget.allocations.create!(label: "Trips", category: "Fd06 Travel", planned_amount: 300, position: 1)
    assert_equal 215.to_d, spent(budget)

    @coffee.merge_into!(@travel)

    budget.reload
    assert_equal ["Fd06 Travel"], budget.scope_rules.dig("include", "categories"), "the merged name is replaced and not listed twice"
    assert_equal 215.to_d, spent(budget)
    assert_equal "Fd06 Travel", b.reload.category
    assert_nil a.reload.category, "two lines of one budget never count the same category twice"
    assert_equal 50.to_d, a.planned_amount
  end

  test "removing a category to Uncategorized archives its budget and disconnects its lines" do
    budget = @user.finance_budgets.create!(period: "month", amount: 500,
      scope_rules: {"include" => {"categories" => ["Fd06 Travel"]}})
    legacy = @user.finance_budgets.create!(period: "year", category: "Fd06 Travel", amount: 2000)
    line = budget.allocations.create!(label: "Holiday", category: "Fd06 Travel", planned_amount: 200)
    spend("Uncategorized", -70)
    assert_equal 200.to_d, spent(budget)
    before = budget.scope_rules.deep_dup

    @travel.remove!

    assert_equal "archived", budget.reload.status
    assert_equal before, budget.scope_rules
    assert_equal ["archived", "Fd06 Travel"], [legacy.reload.status, legacy.category]
    assert_equal [nil, 200.to_d], [line.reload.category, line.planned_amount]
    assert_equal "category_removed", budget.revisions.first.operation
  end

  test "a merge into a category the budget excludes archives the original scope" do
    scope = {"include" => {"categories" => ["Fd06 Coffee"]}, "exclude" => {"categories" => ["Fd06 Travel"]}}
    budget = @user.finance_budgets.create!(period: "month", amount: 300, scope_rules: scope)
    assert_equal 15.to_d, spent(budget)

    @coffee.merge_into!(@travel)

    assert_equal ["archived", scope], [budget.reload.status, budget.scope_rules]
    assert_equal "category_merged", budget.revisions.first.operation
  end

  test "removing an excluded subcategory keeps the parent's budget counting, and a rename that must archive says why" do
    budget = @user.finance_budgets.create!(period: "month", amount: 300,
      scope_rules: {"include" => {"categories" => ["Fd06 Dining"]}, "exclude" => {"categories" => ["Fd06 Coffee"]}})
    assert_equal 40.to_d, spent(budget)
    @coffee.remove!
    assert_equal [], budget.reload.scope_rules.dig("exclude", "categories")
    assert_equal 55.to_d, spent(budget), "the removed category's entries are the parent's now"

    stale = @user.finance_budgets.create!(period: "year", category: "Fd06 Old name", amount: 10)
    holder = @user.finance_budgets.create!(period: "year", category: "Fd06 Journeys", amount: 10)
    Finance::Category.create_for!(@user, name: "Fd06 Old name").rename!("Fd06 Journeys")
    assert_equal ["archived", "Fd06 Old name"], [stale.reload.status, stale.category]
    assert_equal ["category_renamed", "automation:category_renamed"], [stale.revisions.first.operation, stale.revisions.first.reason]
    assert_equal "active", holder.reload.status
  end

  test "remove never destroys a budget: it moves, or is archived with its history when the destination already has one" do
    moving = @user.finance_budgets.create!(period: "month", category: "Fd06 Coffee", amount: 50)
    blocked = @user.finance_budgets.create!(period: "year", category: "Fd06 Coffee", amount: 600)
    @user.finance_budgets.create!(period: "year", category: "Fd06 Dining", amount: 2000)
    period = Finance::BudgetPeriod.create!(budget: blocked, user: @user, starts_on: Date.new(2025, 1, 1), ends_on: Date.new(2025, 12, 31),
      planned_amount: 600, carried_in: 0, spent: 480, carry_out: 0, currency: "USD", status: "closed", closed_at: Time.current)
    line = blocked.allocations.create!(label: "Beans", category: "Fd06 Coffee", planned_amount: 100)

    assert_no_difference -> { Finance::Budget.count } do
      @coffee.remove!
    end

    assert_equal "Fd06 Dining", moving.reload.category
    assert_equal "active", moving.status
    blocked.reload
    assert_equal "archived", blocked.status
    assert_equal "Fd06 Coffee", blocked.category, "an archived budget keeps the name it was planned for"
    assert Finance::BudgetPeriod.exists?(period.id)
    assert_equal "Fd06 Dining", line.reload.category, "its lines still follow the entries, so a restored budget counts real categories"
    revision = blocked.revisions.first
    assert_equal "category_removed", revision.operation
    assert_equal "automation:category_removed", revision.reason
    assert_equal "active", revision.before["status"]
  end

  test "remove of a root category to Uncategorized keeps its legacy budget and its history" do
    budget = @user.finance_budgets.create!(period: "month", category: "Fd06 Travel", amount: 400)
    Finance::BudgetPeriod.create!(budget: budget, user: @user, starts_on: Date.new(2026, 11, 1), ends_on: Date.new(2026, 11, 30),
      planned_amount: 400, carried_in: 0, spent: 100, carry_out: 0, currency: "USD", status: "closed", closed_at: Time.current)
    assert_no_difference -> { Finance::Budget.count } do
      @travel.remove!
    end
    assert_equal 1, Finance::BudgetPeriod.where(budget_id: budget.id).count
    assert_equal ["archived", "Fd06 Travel"], [budget.reload.status, budget.category]
    assert_equal 100.to_d, Finance::BudgetPeriod.find_by!(budget_id: budget.id).spent
  end

  test "closed period history is never rewritten by a rename, but its restatement basis follows" do
    budget = @user.finance_budgets.create!(period: "month", category: "Fd06 Dining", amount: 100)
    period = Finance::BudgetPeriod.create!(budget: budget, user: @user, starts_on: Date.new(2026, 11, 1), ends_on: Date.new(2026, 11, 30),
      planned_amount: 100, carried_in: 0, spent: 70, carry_out: 0, currency: "USD", status: "closed", closed_at: Time.current,
      lines: [{"label" => "Fd06 Dining", "spent" => "70.0"}],
      basis: {"scope" => {"match" => "all", "include" => {"categories" => ["Fd06 Dining"], "include_descendants" => true}, "exclude" => {}}})
    assert @dining.rename!("Fd06 Restaurants")
    period.reload
    assert_equal [{"label" => "Fd06 Dining", "spent" => "70.0"}], period.lines
    assert_equal 70.to_d, period.spent
    assert_equal ["Fd06 Restaurants"], period.basis.dig("scope", "include", "categories")
  end

  test "a merge freezes the restatement basis of closed periods instead of re-measuring them with the destination's spending" do
    budget = @user.finance_budgets.create!(period: "month", category: "Fd06 Coffee", amount: 100)
    spend("Fd06 Coffee", -30, on: Date.new(2026, 11, 10))
    spend("Fd06 Dining", -90, on: Date.new(2026, 11, 12))
    period = Finance::BudgetPeriod.create!(budget: budget, user: @user, starts_on: Date.new(2026, 11, 1), ends_on: Date.new(2026, 11, 30),
      planned_amount: 100, carried_in: 0, spent: 30, carry_out: 70, currency: "USD", status: "closed", closed_at: Time.current,
      basis: {"scope" => {"match" => "all", "include" => {"categories" => ["Fd06 Coffee"], "include_descendants" => true}, "exclude" => {}},
              "rollover_policy" => {"mode" => "both"}, "currency" => "USD"})
    restate = -> { Finance::BudgetRestatements.new(@user, policy: Finance::BudgetClosePolicy.build("restatement")).restate(budget.reload) }

    @coffee.merge_into!(@dining)

    period.reload
    assert_nil period.basis["scope"]
    assert_equal({"operation" => "category_merged", "category" => "Fd06 Coffee", "into" => "Fd06 Dining"}, period.basis["frozen"].except("at"))
    assert_equal [30.to_d, 70.to_d], [period.spent, period.carry_out]
    assert_empty restate.call, "November must not be restated with Dining's 90 as if it were Coffee"
    assert_equal 70.to_d, period.reload.effective_carry_out
  end

  test "every text or JSON column that can hold a category name is registered or deliberately left as history" do
    known = R::REWRITTEN + R::HISTORICAL + R::UNRELATED
    found = ActiveRecord::Base.connection.select_rows(<<~SQL).map { |table, column| "#{table}.#{column}" }
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name LIKE 'finance_budget%'
        AND (data_type IN ('jsonb', 'json') OR column_name LIKE '%categor%')
    SQL
    assert_empty found - known, "new budget column: add it to Finance::BudgetCategoryReferences (REWRITTEN with a rewrite, HISTORICAL or UNRELATED with the reason)"
    assert_empty known - found, "a listed column no longer exists"
  end
end
