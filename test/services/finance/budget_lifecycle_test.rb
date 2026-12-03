require "test_helper"

# Mirrors packages/finance-core/test/budgetLifecycle.test.ts: same table (shared schema), same guards and codes.
class Finance::BudgetLifecycleTest < ActiveSupport::TestCase
  L = Finance::BudgetLifecycle
  TODAY = Date.new(2026, 12, 3)

  test "every listed transition is allowed and every other pair is forbidden" do
    Finance::Domain::BUDGET_STATUSES.each do |from|
      Finance::Domain::BUDGET_STATUSES.each do |to|
        period = (to == "scheduled") ? {kind: "month", starts_on: "2027-01-01"} : {kind: "month"}
        error = L.check(from: from, to: to, period: period, today: TODAY, goal_reached: from == "archived")
        if Finance::Domain::BUDGET_TRANSITIONS.fetch(from).include?(to)
          assert_nil error, "#{from}→#{to}"
        else
          assert_equal "transition_not_allowed", error, "#{from}→#{to}"
        end
      end
    end
  end

  test "date guards" do
    assert_equal "start_date_required", L.check(from: "draft", to: "scheduled", period: {kind: "month"}, today: TODAY)
    assert_equal "start_not_in_future", L.check(from: "draft", to: "scheduled", period: {kind: "month", starts_on: TODAY}, today: TODAY)
    assert_equal "start_in_future", L.check(from: "draft", to: "active", period: {"kind" => "month", "startsOn" => "2026-12-04"}, today: TODAY)
    assert_equal "period_ended", L.check(from: "draft", to: "active", period: {kind: "custom_range", starts_on: "2026-11-01", ends_on: "2026-11-30"}, today: TODAY)
    assert_equal "unarchive_requires_ended", L.check(from: "archived", to: "completed", period: {kind: "month"}, today: TODAY)
    assert_nil L.check(from: "archived", to: "completed", period: {kind: "custom_range", starts_on: "2026-01-01", ends_on: "2026-02-01"}, today: TODAY)
    assert_equal "status_invalid", L.check(from: "active", to: "bogus", period: {kind: "month"}, today: TODAY)
    assert_equal "scheduled", L.activation_status({kind: "custom_range", starts_on: "2026-12-20", ends_on: "2027-01-04"}, TODAY)
    assert_equal "active", L.activation_status({kind: "month"}, TODAY)
  end

  test "automatic transitions are deterministic rules" do
    assert_equal({to: "active", reason: "start_reached"}, L.due(status: "scheduled", period: {kind: "custom_range", starts_on: TODAY, ends_on: TODAY + 7}, today: TODAY))
    assert_equal({to: "completed", reason: "end_passed"}, L.due(status: "scheduled", period: {kind: "custom_range", starts_on: "2026-11-01", ends_on: "2026-11-10"}, today: TODAY))
    assert_equal({to: "completed", reason: "end_passed"}, L.due(status: "paused", period: {kind: "one_time", starts_on: "2026-11-01", ends_on: "2026-12-02"}, today: TODAY))
    assert_equal({to: "completed", reason: "goal_reached"}, L.due(status: "active", period: {kind: "until_goal_reached", starts_on: "2026-01-01"}, today: TODAY, goal_reached: true))
    assert_nil L.due(status: "active", period: {kind: "month"}, today: TODAY)
    assert_nil L.due(status: "draft", period: {kind: "custom_range", starts_on: "2026-11-01", ends_on: "2026-11-10"}, today: TODAY)
  end

  test "state effects" do
    statuses = Finance::Domain::BUDGET_STATUSES
    assert_equal %w[active], statuses.select { |s| L.counts_in_active_totals?(s) }
    assert_equal %w[active], statuses.select { |s| L.alerts_enabled?(s) }
    assert_equal %w[active paused completed], statuses.select { |s| L.tracks_transactions?(s) }
    assert_equal %w[draft scheduled active paused], statuses.select { |s| L.plan_editable?(s) }
  end

  test "apply_due runs through BudgetActions, records an automation revision and is idempotent" do
    user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    legacy = user.finance_budgets.create!(period: "month", amount: 100, alert_percent: 90)
    runner = L.new(user, today: TODAY)
    assert_equal [], runner.apply_due
    unless Finance::Budget.column_names.include?("period_config") && Finance::Domain::BUDGET_PERIODS.include?("custom_range")
      skip "needs the period columns from docs/handoff/budget-engine/migrations and the widened budget_periods"
    end
    trip = user.finance_budgets.create!(period: "custom_range", name: "Japan", amount: 2000, alert_percent: 90, status: "scheduled",
      starts_on: TODAY, ends_on: TODAY + 10, period_config: {kind: "custom_range", starts_on: TODAY.iso8601, ends_on: (TODAY + 10).iso8601})
    done = user.finance_budgets.create!(period: "one_time", name: "Party", amount: 200, alert_percent: 90, status: "active",
      starts_on: TODAY - 30, ends_on: TODAY - 1, period_config: {kind: "one_time", starts_on: (TODAY - 30).iso8601, ends_on: (TODAY - 1).iso8601})
    applied = runner.apply_due
    assert_equal [[trip.id, "active"], [done.id, "completed"]], applied.map { |a| [a[:budget_id], a[:to]] }
    assert_equal "active", trip.reload.status
    assert_equal "completed", done.reload.status
    assert trip.revisions.first.automated?
    assert_equal "automation:start_reached", trip.revisions.first.reason
    assert_equal [], runner.apply_due
    assert_equal "active", legacy.reload.status
  end
end
