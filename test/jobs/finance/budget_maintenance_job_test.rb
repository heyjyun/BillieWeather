require "test_helper"

# W4: scheduled budget maintenance (Budget spec §7, §12, §18) is idempotent and only writes lifecycle
# revisions, period history and notification events.
class Finance::BudgetMaintenanceJobTest < ActiveSupport::TestCase
  setup do
    travel_to Time.utc(2026, 12, 20, 12)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    @cash = @user.finance_bank_accounts.create!(name: "Cash", custom_name: "Cash", account_type: "checking", currency: "USD",
      opening_balance: 0, opening_balance_on: Date.new(2026, 1, 1), include_in_net_worth: true, manual: true)
    @actions = Finance::BudgetActions.new(@user)
  end

  def spend(amount, on, category)
    Finance::Transaction.create!(user: @user, bank_account: @cash, entry_origin: "manual", kind: "expense", amount: -amount, booked_on: on,
      description: "Synthetic", original_description: "Synthetic", category: category, category_source: "user")
  end

  test "applies due transitions, closes finished periods and notifies once; a rerun changes nothing" do
    spend(150, Date.new(2026, 12, 3), "Travel")
    spend(40, Date.new(2026, 11, 3), "Travel")
    spend(70, Date.new(2026, 12, 4), "Shopping")
    over = @actions.create(scope: "category:Travel", amount: "100", period: "month").budget
    over.update_columns(created_at: Time.utc(2026, 10, 15))
    paused = @actions.create(scope: "category:Shopping", amount: "50", period: "month").budget
    assert @actions.transition_status(paused.id, status: "paused").ok
    starting = @actions.create(scope: "category:Food & dining", amount: "100", period: "month", starts_on: "2027-01-01").budget
    ended = @actions.create(amount: "300", period: "year", starts_on: "2026-01-01", ends_on: "2026-12-10").budget
    assert_equal %w[active scheduled active], [over, starting, ended].map { |budget| budget.reload.status }
    snapshot = -> { [Finance::Transaction.count, Finance::Transaction.sum(:amount), [over, paused, starting, ended].map { |b| b.reload.amount }] }
    ledger = snapshot.call

    first = Finance::BudgetMaintenanceJob.perform_now # December 20
    assert_equal 0, first[:failures]
    assert_equal "completed", ended.reload.status
    assert_equal "automation:end_passed", ended.revisions.first.reason
    assert_equal "scheduled", starting.reload.status
    if Finance::BudgetNotification.available?
      assert_equal ["over_limit"], Finance::BudgetNotification.where(budget_id: over.id).pluck(:kind)
      assert_empty Finance::BudgetNotification.where(budget_id: [paused.id, ended.id, starting.id]), "only active budgets alert"
    end

    travel_to Time.utc(2027, 1, 2, 12) # the scheduled budget's start has been reached
    second = Finance::BudgetMaintenanceJob.perform_now
    assert_equal 0, second[:failures]
    assert_equal 1, second[:transitions]
    assert_equal "active", starting.reload.status
    assert_equal "automation:start_reached", starting.revisions.first.reason
    if Finance::BudgetPeriod.available?
      closed = Finance::BudgetPeriod.where(budget_id: over.id).order(:starts_on).pluck(:starts_on, :spent)
      assert_equal [[Date.new(2026, 10, 1), 0], [Date.new(2026, 11, 1), 40], [Date.new(2026, 12, 1), 150]], closed.map { |on, spent| [on, spent.to_i] }
      assert Finance::BudgetPeriod.where(budget_id: paused.id).exists?, "paused budgets keep their history"
      assert_equal [[Date.new(2026, 1, 1), Date.new(2026, 12, 10)]], Finance::BudgetPeriod.where(budget_id: ended.id).pluck(:starts_on, :ends_on)
    end

    counts = -> {
      [Finance::BudgetRevision.count, Finance::BudgetNotification.available? ? Finance::BudgetNotification.count : 0,
        Finance::BudgetPeriod.available? ? Finance::BudgetPeriod.count : 0, Finance::AuditEvent.count, Finance::Budget.pluck(:id, :status).sort]
    }
    before = counts.call
    third = Finance::BudgetMaintenanceJob.perform_now
    assert_equal [0, 0, 0], third.values_at(:transitions, :closed_periods, :notifications)
    assert_equal before, counts.call, "a rerun is a no-op"
    assert_equal ledger, snapshot.call, "no transaction or plan amount changes"
  end

  test "draft budgets are never monitored or advanced, and a person's failure does not stop the others" do
    draft = @actions.create(scope: "category:Travel", amount: "100", period: "month", status: "draft").budget
    spend(500, Date.new(2026, 12, 3), "Travel")
    other = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    other_budget = Finance::BudgetActions.new(other).create(amount: "100", period: "month", starts_on: "2026-12-25").budget
    assert_equal "scheduled", other_budget.status

    third = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    third_budget = Finance::BudgetActions.new(third).create(amount: "100", period: "month", starts_on: "2026-12-25").budget

    travel_to Time.utc(2026, 12, 26, 12)
    original = Finance::BudgetMaintenanceJob.method(:maintain)
    failing = lambda do |user, **options|
      raise "synthetic failure" if user.id == other.id
      original.call(user, **options)
    end
    Finance::BudgetMaintenanceJob.stub(:maintain, failing) do
      error = assert_raises(RuntimeError) { Finance::BudgetMaintenanceJob.perform_now }
      assert_match "1 people need retry", error.message
    end
    assert_equal "active", third_budget.reload.status, "the other people were still maintained"
    assert_equal "scheduled", other_budget.reload.status
    result = Finance::BudgetMaintenanceJob.perform_now(other.id)
    assert_equal 1, result[:users]
    assert_equal "active", other_budget.reload.status
    assert_equal "draft", draft.reload.status
    assert_empty Finance::BudgetNotification.where(budget_id: draft.id) if Finance::BudgetNotification.available?
    assert_empty Finance::BudgetPeriod.where(budget_id: draft.id) if Finance::BudgetPeriod.available?
  end
end
