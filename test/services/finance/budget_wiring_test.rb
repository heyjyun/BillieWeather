require "test_helper"

# W3: Finance::BudgetPeriods / BudgetScopes / BudgetLifecycle / BudgetRollover / BudgetNotifications wired into
# Finance::Budget#status_on / #method_status and Finance::BudgetActions (Budget spec §7, §8, §12, §18).
class Finance::BudgetWiringTest < ActiveSupport::TestCase
  setup do
    travel_to Time.utc(2026, 12, 20, 12)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    @cash = @user.finance_bank_accounts.create!(name: "Cash", custom_name: "Cash", account_type: "checking", currency: "USD",
      opening_balance: 0, opening_balance_on: Date.new(2026, 1, 1), include_in_net_worth: true, manual: true)
    @actions = Finance::BudgetActions.new(@user)
    @tree = Finance::CategoryTree.new(@user)
  end

  def spend(amount, on, category, **extra)
    Finance::Transaction.create!(user: @user, bank_account: @cash, entry_origin: "manual", kind: "expense", amount: -amount, booked_on: on,
      description: "Synthetic", original_description: "Synthetic", category: category, category_source: "user", **extra)
  end

  def month_start = Finance::Book.default_for(@user).month_start_day

  # --- §8 compound scopes through status_on / method_status / query ---------------------------------

  test "a compound scope drives status_on, method_status and query; budgets without scope_rules keep the legacy scope" do
    spend(60, Date.new(2026, 12, 3), "Food & dining")
    spend(30, Date.new(2026, 12, 4), "Travel")
    spend(50, Date.new(2026, 12, 5), "Shopping")
    spend(999, Date.new(2026, 11, 28), "Travel") # previous month
    scope = {match: "any", include: {categories: ["Food & dining", "Travel"]}, exclude: {}}
    result = @actions.create(amount: "100", period: "month", scope_rules: scope)
    assert result.ok, result.errors.inspect
    budget = result.budget.reload
    assert_equal "any", budget.scope_rules["match"]
    status = budget.status_on(Date.new(2026, 12, 20), month_start: month_start, tree: @tree)
    assert_equal 90.to_d, status[:spent]
    assert_equal [Date.new(2026, 12, 1), Date.new(2026, 12, 31)], [status[:from], status[:to]]
    assert_equal 90.to_d, budget.method_status(Date.new(2026, 12, 20), month_start: month_start, tree: @tree)[:actual]
    assert_equal 90.to_d, @actions.query.find { |row| row[:budget].id == budget.id }[:status][:spent]

    legacy = @user.finance_budgets.create!(period: "month", category: "Travel", amount: 100)
    assert_equal 30.to_d, legacy.status_on(Date.new(2026, 12, 20), month_start: month_start, tree: @tree)[:spent]
    everything = @user.finance_budgets.create!(period: "year", amount: 5000)
    assert_equal 1139.to_d, everything.status_on(Date.new(2026, 12, 20), month_start: month_start, tree: @tree)[:spent]
  end

  test "an exclusion inside a compound scope removes matching spending" do
    spend(60, Date.new(2026, 12, 3), "Food & dining")
    spend(30, Date.new(2026, 12, 4), "Travel")
    budget = @actions.create(amount: "100", period: "month", scope_rules: {include: {}, exclude: {categories: ["Travel"]}}).budget
    assert_equal 60.to_d, budget.status_on(Date.new(2026, 12, 20), month_start: month_start, tree: @tree)[:spent]
  end

  test "scope_rules are validated, and cannot be combined with a legacy scope" do
    bad = @actions.create(amount: "100", period: "month", scope_rules: {match: "some"})
    assert_not bad.ok
    assert_equal "scope_match_invalid", bad.code
    both = @actions.create(scope: "category:Travel", amount: "100", period: "month", scope_rules: {include: {categories: ["Food & dining"]}})
    assert_not both.ok
    assert_equal "scope_conflict", both.code
    assert_equal 0, @user.finance_budgets.count
  end

  # --- §7 period config windows ---------------------------------------------------------------------

  test "period_config windows: a custom month start and a fiscal year" do
    monthly = @actions.create(amount: "100", period_config: {kind: "month", month_start_day: 15})
    assert monthly.ok, monthly.errors.inspect
    assert_equal "month", monthly.budget.period
    assert_equal({"kind" => "month", "month_start_day" => 15}, monthly.budget.reload.period_config)
    status = monthly.budget.status_on(Date.new(2026, 12, 20), month_start: month_start, tree: @tree)
    assert_equal [Date.new(2026, 12, 15), Date.new(2027, 1, 14)], [status[:from], status[:to]]

    fiscal = @actions.create(amount: "1000", scope: "category:Travel", period: "month", period_config: {kind: "year", fiscalYearStartMonth: 4})
    assert fiscal.ok, fiscal.errors.inspect
    assert_equal "year", fiscal.budget.period, "period_config's kind wins over `period`"
    window = fiscal.budget.method_status(Date.new(2026, 12, 20), month_start: month_start, tree: @tree)
    assert_equal [Date.new(2026, 4, 1), Date.new(2027, 3, 31)], [window[:from], window[:to]]
  end

  test "a stored monthly period_config without its own start day follows the book like a legacy budget" do
    budget = @actions.create(amount: "100", period_config: {kind: "month"}).budget
    Finance::Book.default_for(@user).update!(month_start_day: 10)
    legacy = @user.finance_budgets.create!(period: "month", category: "Travel", amount: 100)
    assert_equal legacy.period_bounds(Date.new(2026, 12, 20), 10), budget.period_bounds(Date.new(2026, 12, 20), 10)
    assert_equal [Date.new(2026, 12, 10), Date.new(2027, 1, 9)], budget.period_bounds(Date.new(2026, 12, 20), 10)
  end

  test "period kinds the database cannot store yet are refused with a clear code, and accepted once it is widened" do
    weekly = @actions.create(amount: "100", period_config: {kind: "weekly", week_start_day: 1})
    unless Finance::Budget.storable_periods.include?("weekly")
      assert_not weekly.ok
      assert_equal "period_kind_unavailable", weekly.code
      assert_equal [I18n.t("budget_planning.issues.period_kind_unavailable")], weekly.errors
      assert_equal 0, @user.finance_budgets.count
      model = @user.finance_budgets.new(period: "weekly", amount: 100)
      assert_not model.valid?
      assert_includes model.errors[:period], I18n.t("budget_planning.issues.period_kind_unavailable")
    end
    # With a widened check constraint the same budget validates and gets weekly windows.
    Finance::Budget.stub(:storable_periods, Finance::Domain::BUDGET_PERIOD_KINDS) do
      budget = @user.finance_budgets.new(period: "weekly", amount: 100, period_config: {"kind" => "weekly", "week_start_day" => 1})
      assert budget.valid?, budget.errors.full_messages.inspect
      assert_equal [Date.new(2026, 12, 14), Date.new(2026, 12, 20)], budget.period_bounds(Date.new(2026, 12, 20), 1)
      goal = @user.finance_budgets.new(period: "until_goal_reached", amount: 100, period_config: {"kind" => "until_goal_reached"}, starts_on: Date.new(2026, 12, 1))
      assert goal.valid?, goal.errors.full_messages.inspect
      status = goal.status_on(Date.new(2026, 12, 20), month_start: 1, tree: @tree)
      assert_equal [Date.new(2026, 12, 1), Date.new(2026, 12, 20)], [status[:from], status[:to]]
      assert status[:open_ended]
      no_start = @user.finance_budgets.new(period: "custom_range", amount: 100, period_config: {"kind" => "custom_range"})
      assert_not no_start.valid?
      assert_includes no_start.errors[:period], I18n.t("budget_planning.issues.period_starts_on_required")
    end
  end

  test "invalid period settings, dates and settings documents are refused with their problem codes" do
    assert_equal "period_month_start_day_invalid", @actions.create(amount: "100", period_config: {kind: "month", month_start_day: 31}).code
    assert_equal "period_kind_invalid", @actions.create(amount: "100", period_config: {kind: "fortnightly"}).code
    assert_equal "period_date_invalid", @actions.create(amount: "100", period: "month", starts_on: "2026-13-01").code
    assert_equal "period_ends_before_starts", @actions.create(amount: "100", period: "month", starts_on: "2026-12-10", ends_on: "2026-12-01").code
    assert_equal "rollover_mode_invalid", @actions.create(amount: "100", period: "month", rollover_policy: {mode: "sometimes"}).code
    assert_equal "notification_threshold_invalid", @actions.create(amount: "100", period: "month", notification_preferences: {approaching_thresholds: [150]}).code
    assert_equal "automation_invalid", @actions.create(amount: "100", period: "month", automation: {launch_rockets: true}).code
    assert_equal 0, @user.finance_budgets.count
    ok = @actions.create(amount: "100", period: "month", rollover_policy: {mode: "surplus", surplus_cap: 50},
      notification_preferences: {approachingThresholds: [50, 80]}, automation: {auto_renew: true})
    assert ok.ok, ok.errors.inspect
    budget = ok.budget.reload
    assert_equal "surplus", budget.rollover_policy["mode"]
    assert_equal [50, 80], budget.notification_preferences["approachingThresholds"]
    assert_equal({"auto_renew" => true}, budget.automation)
  end

  # --- §12 lifecycle ---------------------------------------------------------------------------------

  test "a future start creates a scheduled budget that activates through the lifecycle" do
    budget = @actions.create(amount: "100", period: "month", starts_on: "2027-01-01").budget
    assert_equal "scheduled", budget.status
    assert_equal Date.new(2027, 1, 1), budget.starts_on
    early = @actions.transition_status(budget.id, status: "active")
    assert_not early.ok
    assert_equal "start_in_future", early.code
    assert_equal "scheduled", budget.reload.status
    assert @actions.transition_status(budget.id, status: "draft").ok, "scheduled → draft is allowed by the shared table"
    assert_equal "start_in_future", @actions.create(amount: "100", period: "month", scope: "category:Travel", starts_on: "2027-01-01", status: "active").code
  end

  test "forbidden transitions are refused with lifecycle codes and change nothing" do
    budget = @actions.create(amount: "100", period: "month").budget
    assert_equal "active", budget.status
    refused = @actions.transition_status(budget.id, status: "draft")
    assert_not refused.ok
    assert_equal "transition_not_allowed", refused.code
    assert_equal [I18n.t("budget_planning.issues.lifecycle_transition_not_allowed")], refused.errors
    assert_equal "status_invalid", @actions.transition_status(budget.id, status: "deleted").code
    assert_equal "active", budget.reload.status
    assert_empty budget.revisions

    draft = @actions.create(amount: "100", period: "month", scope: "category:Travel", status: "draft").budget
    assert_equal "start_date_required", @actions.transition_status(draft.id, status: "scheduled").code

    assert @actions.transition_status(budget.id, status: "archived").ok
    unarchive = @actions.transition_status(budget.id, status: "completed")
    assert_equal "unarchive_requires_ended", unarchive.code, "a running period cannot be marked completed from the archive"

    ended = @actions.create(amount: "100", period: "month", scope: "category:Food & dining", starts_on: "2026-11-01", ends_on: "2026-11-30").budget
    assert @actions.transition_status(ended.id, status: "paused").ok
    assert_equal "period_ended", @actions.transition_status(ended.id, status: "active").code
    assert @actions.transition_status(ended.id, status: "completed").ok, "paused → completed is allowed"
    assert @actions.transition_status(ended.id, status: "archived").ok
    assert @actions.transition_status(ended.id, status: "completed").ok, "an ended budget can leave the archive as completed"
  end

  test "updates accept the new settings, keep period_config consistent with period, and record them in revisions" do
    budget = @actions.create(amount: "100", period_config: {kind: "month", month_start_day: 5}).budget
    result = @actions.update(budget.id, scope_rules: {include: {categories: ["Travel"]}}, rollover_policy: {mode: "both"}, ends_on: "2027-06-30")
    assert result.ok, result.errors.inspect
    budget.reload
    assert_equal ["Travel"], budget.scope_rules.dig("include", "categories")
    assert_equal Date.new(2027, 6, 30), budget.ends_on
    revision = budget.revisions.first
    assert_includes revision.changed_fields, "scope_rules"
    assert_includes revision.changed_fields, "ends_on"

    assert @actions.update(budget.id, period: "year").ok
    assert_equal({"kind" => "year", "month_start_day" => 5}, budget.reload.period_config)
    assert_equal "year", budget.period
    assert_equal "rollover_cap_invalid", @actions.update(budget.id, rollover_policy: {mode: "surplus", surplus_cap: -1}).code
    assert @actions.update(budget.id, scope_rules: {}).ok
    assert_equal({}, budget.reload.scope_rules)
    assert @actions.update(budget.id, amount: "120").ok, "the legacy signature still works"
  end

  # --- Paused, drafts and the person's today ---------------------------------------------------------

  test "paused budgets keep tracking but are neither monitored nor alerted; drafts are never monitored" do
    spend(150, Date.new(2026, 12, 3), "Travel")
    budget = @actions.create(scope: "category:Travel", amount: "100", period: "month").budget
    assert @actions.transition_status(budget.id, status: "paused").ok
    draft = @actions.create(scope: "category:Shopping", amount: "100", period: "month", status: "draft").budget
    rows = @actions.query.index_by { |row| row[:budget].id }
    assert_equal 150.to_d, rows[budget.id][:status][:spent], "paused budgets keep matching transactions"
    assert_equal [false, true], rows[budget.id].values_at(:monitored, :tracking)
    assert_equal [false, false], rows[draft.id].values_at(:monitored, :tracking)
    assert_empty @actions.query(active_only: true)
    if Finance::BudgetNotification.available?
      assert_empty Finance::BudgetNotifications.new(@user).evaluate(budget.reload)
      assert @actions.transition_status(budget.id, status: "active").ok
      assert_equal ["over_limit"], Finance::BudgetNotifications.new(@user).evaluate(budget.reload).map(&:kind)
    end
  end

  test "query defaults to the person's own today, not the server's date" do
    tokyo = create(:onboarded_user, usage_region: "US", time_zone: "Tokyo")
    travel_back
    travel_to Time.utc(2026, 11, 30, 20) # already December 1 in Tokyo
    tokyo.finance_budgets.create!(period: "month", amount: 100)
    row = Finance::BudgetActions.new(tokyo).query.first
    assert_equal Date.new(2026, 12, 1), row[:status][:from]
  end
end
