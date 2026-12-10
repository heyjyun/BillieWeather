require "test_helper"

# NIGHTLY_REVIEW F4 / owner decision O4 (WS06): a closed budget period is never edited; late data becomes a
# versioned restatement (default) or, under the grace-period policy, lands before a later close. The pure parts
# replay the fixture shared with packages/finance-core/test/budgetRestatement.test.ts.
class Finance::BudgetRestatementsTest < ActiveSupport::TestCase
  P = Finance::BudgetClosePolicy
  FIXTURE = JSON.parse(Rails.root.join("packages/finance-core/fixtures/budget-restatements.json").read)
  RESTATE = P.build("restatement")
  GRACE = P.build("grace_period", 30)

  def major(minor) = minor.to_d / 100

  # --- shared fixture ---------------------------------------------------------------------------------

  test "shared fixture: policies, closing dates and restatement chains match the TypeScript twin" do
    FIXTURE.fetch("policies").each do |c|
      assert_equal c.fetch("expected"), P.build(c["mode"], c["graceDays"]).then { |p| {"mode" => p[:mode], "graceDays" => p[:grace_days]} }, c.fetch("name")
    end
    FIXTURE.fetch("closable").each do |c|
      policy = {mode: c.dig("policy", "mode"), grace_days: c.dig("policy", "graceDays")}
      to = c["to"] && Date.iso8601(c["to"])
      assert_equal c.fetch("closable"), P.closable?(to, Date.iso8601(c.fetch("today")), policy), c.fetch("name")
      assert_equal c.fetch("inGrace"), P.in_grace?(to, Date.iso8601(c.fetch("today")), policy), c.fetch("name")
    end
    FIXTURE.fetch("chains").each do |c|
      periods = c.fetch("periods").each_with_index.map do |period, index|
        recorded = period["lastRecorded"]
        {key: index, from: Date.iso8601(period.fetch("from")), to: Date.iso8601(period.fetch("to")), planned: major(period.fetch("plannedMinor")),
         carried_in: major(period.fetch("carriedInMinor")), spent: major(period.fetch("spentMinor")), carry_out: major(period.fetch("carryOutMinor")),
         measured: period["measuredSpentMinor"] && major(period["measuredSpentMinor"]), rollover: period["rollover"],
         last_recorded: recorded && {spent: major(recorded.fetch("spentMinor")), carried_in: major(recorded.fetch("carriedInMinor")), applied: recorded.fetch("applied")}}
      end
      policy = {mode: c.dig("policy", "mode"), grace_days: c.dig("policy", "graceDays")}
      actual = Finance::BudgetRestatements.plan(periods, policy).map do |item|
        minor = ->(value) { (value * 100).to_i }
        {"from" => item[:from].iso8601, "reason" => item[:reason], "applied" => item[:applied],
         "previous" => {"spentMinor" => minor.call(item[:previous][:spent]), "carriedInMinor" => minor.call(item[:previous][:carried_in]), "carryOutMinor" => minor.call(item[:previous][:carry_out])},
         "spentMinor" => minor.call(item[:spent]), "carriedInMinor" => minor.call(item[:carried_in]), "carryOutMinor" => minor.call(item[:carry_out])}
      end
      assert_equal c.fetch("expected"), actual, c.fetch("name")
    end
  end

  test "the configured policy: safe default, and an unknown value never loosens it" do
    # O4 is the owner's decision: unconfigured, a period closes as before and its figures never change afterwards.
    assert_equal({mode: "grace_period", grace_days: 0}, P.build)
    refute P.applies_restatements?(P.build)
    with_env("BILLIE_BUDGET_CLOSED_PERIOD_POLICY" => nil, "BILLIE_BUDGET_CLOSE_GRACE_DAYS" => nil) { assert_equal({mode: "grace_period", grace_days: 0}, P.current) }
    with_env("BILLIE_BUDGET_CLOSED_PERIOD_POLICY" => "overwrite", "BILLIE_BUDGET_CLOSE_GRACE_DAYS" => "x") { assert_equal({mode: "grace_period", grace_days: 0}, P.current) }
    with_env("BILLIE_BUDGET_CLOSED_PERIOD_POLICY" => "restatement", "BILLIE_BUDGET_CLOSE_GRACE_DAYS" => nil) { assert_equal({mode: "restatement", grace_days: 0}, P.current) }
    with_env("BILLIE_BUDGET_CLOSED_PERIOD_POLICY" => "grace_period", "BILLIE_BUDGET_CLOSE_GRACE_DAYS" => nil) { assert_equal({mode: "grace_period", grace_days: 30}, P.current) }
    with_env("BILLIE_BUDGET_CLOSED_PERIOD_POLICY" => "grace_period", "BILLIE_BUDGET_CLOSE_GRACE_DAYS" => "45") { assert_equal({mode: "grace_period", grace_days: 45}, P.current) }
  end

  # --- the ledger ---------------------------------------------------------------------------------------

  setup do
    @user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    @cash = @user.finance_bank_accounts.create!(name: "Cash", custom_name: "Cash", account_type: "checking", currency: "USD",
      opening_balance: 0, opening_balance_on: Date.new(2026, 1, 1), include_in_net_worth: true, manual: true)
  end

  def with_env(values)
    saved = values.keys.to_h { |key| [key, ENV[key]] }
    values.each { |key, value| value.nil? ? ENV.delete(key) : ENV[key] = value }
    yield
  ensure
    saved.each { |key, value| value.nil? ? ENV.delete(key) : ENV[key] = value }
  end

  # An entry recorded at `at` (by default on the day it is dated, so it is not "late" for a later close).
  def spend(amount, on, category: "Food & dining", kind: "expense", at: Time.utc(on.year, on.month, on.day, 12))
    Finance::Transaction.create!(user: @user, bank_account: @cash, entry_origin: "manual", kind: kind, amount: amount, booked_on: on,
      description: "Synthetic", original_description: "Synthetic", category: category, category_source: "user")
      .tap { |row| row.update_columns(created_at: at, updated_at: at) }
  end

  def budget(created: Time.utc(2026, 9, 1), **attributes)
    @user.finance_budgets.create!({period: "month", category: "Food & dining", amount: 100, alert_percent: 90, rollover_policy: {"mode" => "both"}}.merge(attributes))
      .tap { |row| row.update_columns(created_at: created) }
  end

  def history(today, policy = RESTATE) = Finance::BudgetHistory.new(@user, today: today, policy: policy)

  def maintain(today, policy = RESTATE) = Finance::BudgetMaintenanceJob.maintain(@user, today: today, policy: policy)

  def frozen(row) = row.reload.attributes.slice("planned_amount", "carried_in", "spent", "carry_out", "lines", "overrides", "unconverted_count", "status", "closed_at")

  test "restatement policy: a late import into a closed period keeps the closed row and appends a versioned correction that the carry follows" do
    plan = budget(created: Time.utc(2026, 11, 1))
    spend(-30, Date.new(2026, 11, 5))
    travel_to(Time.utc(2026, 12, 1, 8)) { maintain(Date.new(2026, 12, 1)) }
    november = Finance::BudgetPeriod.find_by!(budget_id: plan.id, starts_on: Date.new(2026, 11, 1))
    original = frozen(november)
    assert_equal [30.to_d, 70.to_d], [november.spent, november.carry_out]
    assert_equal "restatement", november.basis.dig("close_policy", "mode")
    assert_equal ["Food & dining"], november.basis.dig("scope", "include", "categories")
    assert_equal 70.to_d, history(Date.new(2026, 12, 2)).current(plan)[:carried_in]

    late = spend(-90, Date.new(2026, 11, 28), at: Time.utc(2026, 12, 6, 9)) # the card statement arrives on the 6th
    result = travel_to(Time.utc(2026, 12, 7, 8)) { maintain(Date.new(2026, 12, 7)) }

    assert_equal 1, result[:restatements]
    assert_equal original, frozen(november), "the closed row is exactly as it closed"
    restatement = november.restatements.sole
    assert_equal [1, "late_transactions", "restatement", true], [restatement.version, restatement.reason, restatement.policy, restatement.applied]
    assert_equal [30.to_d, 0.to_d, 70.to_d], [restatement.previous_spent, restatement.previous_carried_in, restatement.previous_carry_out]
    assert_equal [120.to_d, 0.to_d, -20.to_d], [restatement.spent, restatement.carried_in, restatement.carry_out]
    assert_equal [late.id], restatement.trigger["late_transaction_ids"]
    assert_equal 1, restatement.trigger["late_transaction_count"]
    assert restatement.trigger["since"].present? && restatement.trigger["measured_at"].present?

    current = history(Date.new(2026, 12, 7)).current(plan)
    assert_equal(-20.to_d, current[:carried_in])
    assert_equal 80.to_d, current[:available]
    record = history(Date.new(2026, 12, 7)).closed_records(plan).sole
    assert_equal [120.to_d, -20.to_d, 1], [record[:spent], record[:carry_out], record[:restated]]
    assert_equal({carried_in: 0.to_d, spent: 30.to_d, carry_out: 70.to_d}, record[:original])
    assert_equal 1, history(Date.new(2026, 12, 7)).restatements(plan).size

    assert_no_difference -> { Finance::BudgetPeriodRestatement.count } do
      travel_to(Time.utc(2026, 12, 8, 8)) { assert_equal 0, maintain(Date.new(2026, 12, 8))[:restatements] }
    end
  end

  test "restatement policy: a correction chains through every later closed period and into the open one" do
    plan = budget(created: Time.utc(2026, 8, 1))
    spend(-80, Date.new(2026, 8, 10))
    spend(-100, Date.new(2026, 9, 10))
    spend(-90, Date.new(2026, 10, 10))
    spend(-100, Date.new(2026, 11, 10))
    travel_to(Time.utc(2026, 12, 1, 8)) { maintain(Date.new(2026, 12, 1)) }
    rows = Finance::BudgetPeriod.where(budget_id: plan.id).chronological.to_a
    assert_equal [20, 20, 30, 30].map(&:to_d), rows.map(&:carry_out)
    originals = rows.map { |row| frozen(row) }

    fixed = Finance::Transaction.find_by!(user: @user, booked_on: Date.new(2026, 9, 10))
    travel_to(Time.utc(2026, 12, 3, 9)) { fixed.update!(amount: -125) } # a retroactive correction of September
    travel_to(Time.utc(2026, 12, 4, 8)) { assert_equal 3, maintain(Date.new(2026, 12, 4))[:restatements] }

    assert_equal originals, rows.map { |row| frozen(row) }
    assert_empty rows[0].restatements.reload
    september, october, november = rows[1..].map { |row| row.restatements.reload.sole }
    assert_equal ["transaction_corrections", "carry_chain", "carry_chain"], [september, october, november].map(&:reason)
    assert_equal [fixed.id], september.trigger["changed_transaction_ids"]
    assert_equal [-5, 5, 5].map(&:to_d), [september, october, november].map(&:carry_out)
    assert_equal [20, -5, 5].map(&:to_d), [september, october, november].map(&:carried_in)
    assert_equal({"period_id" => rows[1].id, "starts_on" => "2026-09-01", "version" => 1}, october.trigger["upstream"])
    assert_equal 5.to_d, history(Date.new(2026, 12, 4)).current(plan)[:carried_in]

    travel_to(Time.utc(2026, 12, 9, 9)) { fixed.update!(amount: -100) } # and corrected back: a second version, never an edit
    travel_to(Time.utc(2026, 12, 10, 8)) { maintain(Date.new(2026, 12, 10)) }
    versions = rows[1].restatements.reload
    assert_equal [1, 2], versions.map(&:version)
    assert_equal [125.to_d, 100.to_d], [versions.last.previous_spent, versions.last.spent]
    assert_equal [-5.to_d, 20.to_d], [versions.last.previous_carry_out, versions.last.carry_out]
    assert_equal 30.to_d, history(Date.new(2026, 12, 10)).current(plan)[:carried_in]
    assert_equal originals, rows.map { |row| frozen(row) }
    assert_raises(ActiveRecord::ReadOnlyRecord) { versions.first.update!(spent: 1) }
  end

  test "restatement policy: a period closing after a correction takes the corrected carry" do
    plan = budget(created: Time.utc(2026, 10, 1))
    spend(-40, Date.new(2026, 10, 10))
    travel_to(Time.utc(2026, 11, 1, 8)) { maintain(Date.new(2026, 11, 1)) }
    spend(-70, Date.new(2026, 10, 30), at: Time.utc(2026, 11, 20, 9))
    spend(-10, Date.new(2026, 11, 12))
    travel_to(Time.utc(2026, 12, 1, 8)) { maintain(Date.new(2026, 12, 1)) }
    october, november = Finance::BudgetPeriod.where(budget_id: plan.id).chronological.to_a
    assert_equal [60.to_d, -10.to_d], [october.carry_out, october.effective_carry_out]
    assert_equal [-10.to_d, 80.to_d], [november.carried_in, november.carry_out]
    assert_empty november.restatements
  end

  test "a later edit of the budget's scope or a category rename never restates the past" do
    plan = budget(created: Time.utc(2026, 11, 1), category: nil, scope_rules: {"include" => {"categories" => ["Food & dining"]}})
    spend(-30, Date.new(2026, 11, 5))
    spend(-55, Date.new(2026, 11, 6), category: "Shopping")
    travel_to(Time.utc(2026, 12, 1, 8)) { maintain(Date.new(2026, 12, 1)) }
    plan.update!(scope_rules: {"include" => {"categories" => ["Shopping"]}})
    travel_to(Time.utc(2026, 12, 2, 8)) { assert_equal 0, maintain(Date.new(2026, 12, 2))[:restatements] }
    category = Finance::Category.for_user(@user).find_by!(name: "Food & dining")
    travel_to(Time.utc(2026, 12, 3, 8)) { assert category.rename!("Fd06 Eating") }
    travel_to(Time.utc(2026, 12, 4, 8)) { assert_equal 0, maintain(Date.new(2026, 12, 4))[:restatements] }
    assert_equal 30.to_d, Finance::BudgetPeriod.find_by!(budget_id: plan.id).effective_spent
  end

  test "a period closed before the basis existed is never restated" do
    plan = budget(created: Time.utc(2026, 11, 1))
    Finance::BudgetPeriod.create!(budget: plan, user: @user, starts_on: Date.new(2026, 11, 1), ends_on: Date.new(2026, 11, 30),
      planned_amount: 100, carried_in: 0, spent: 30, carry_out: 70, currency: "USD", status: "closed", closed_at: Time.utc(2026, 12, 1))
    spend(-90, Date.new(2026, 11, 28), at: Time.utc(2026, 12, 6, 9))
    assert_equal 0, maintain(Date.new(2026, 12, 7))[:restatements]
    assert_equal 70.to_d, history(Date.new(2026, 12, 7)).current(plan)[:carried_in]
  end

  test "grace period policy: a late import before the close is simply counted, and the carry is live while waiting" do
    plan = budget(created: Time.utc(2026, 11, 1))
    spend(-30, Date.new(2026, 11, 5))
    travel_to(Time.utc(2026, 12, 1, 8)) { assert_equal 0, maintain(Date.new(2026, 12, 1), GRACE)[:closed_periods] }
    assert_equal 70.to_d, history(Date.new(2026, 12, 2), GRACE).current(plan)[:carried_in], "the finished, still open November already carries"

    spend(-90, Date.new(2026, 11, 28), at: Time.utc(2026, 12, 6, 9))
    assert_equal(-20.to_d, history(Date.new(2026, 12, 7), GRACE).current(plan)[:carried_in])
    travel_to(Time.utc(2026, 12, 30, 8)) { assert_equal 0, maintain(Date.new(2026, 12, 30), GRACE)[:closed_periods] }
    travel_to(Time.utc(2026, 12, 31, 8)) { assert_equal 1, maintain(Date.new(2026, 12, 31), GRACE)[:closed_periods] }

    november = Finance::BudgetPeriod.find_by!(budget_id: plan.id)
    assert_equal [120.to_d, -20.to_d], [november.spent, november.carry_out]
    assert_equal({"mode" => "grace_period", "grace_days" => 30}, november.basis["close_policy"])
    assert_empty november.restatements
    assert_equal(-20.to_d, history(Date.new(2026, 12, 31), GRACE).current(plan)[:carried_in])
  end

  test "grace period policy: after the close history is frozen; a later difference is recorded once and changes nothing" do
    plan = budget(created: Time.utc(2026, 10, 1))
    spend(-30, Date.new(2026, 10, 5))
    travel_to(Time.utc(2026, 12, 1, 8)) { assert_equal 1, maintain(Date.new(2026, 12, 1), GRACE)[:closed_periods] }
    october = Finance::BudgetPeriod.find_by!(budget_id: plan.id)
    original = frozen(october)
    spend(-90, Date.new(2026, 10, 28), at: Time.utc(2026, 12, 5, 9))

    travel_to(Time.utc(2026, 12, 6, 8)) { assert_equal 1, maintain(Date.new(2026, 12, 6), GRACE)[:restatements] }
    travel_to(Time.utc(2026, 12, 7, 8)) { assert_equal 0, maintain(Date.new(2026, 12, 7), GRACE)[:restatements] }

    assert_equal original, frozen(october)
    noted = october.restatements.sole
    assert_equal ["late_transactions", "grace_period", false], [noted.reason, noted.policy, noted.applied]
    assert_equal [30.to_d, 120.to_d], [noted.previous_spent, noted.spent]
    assert_equal [30.to_d, 70.to_d], [october.effective_spent, october.effective_carry_out]
    record = history(Date.new(2026, 12, 7), GRACE).closed_records(plan).sole
    assert_equal 70.to_d, record[:carry_out]
    assert_nil record[:restated]

    # The owner switches to restatement: the recorded difference now counts, as version 2.
    travel_to(Time.utc(2026, 12, 8, 8)) { assert_equal 1, maintain(Date.new(2026, 12, 8), RESTATE)[:restatements] }
    assert_equal [false, true], october.restatements.reload.map(&:applied)
    assert_equal(-20.to_d, october.effective_carry_out)
    assert_equal original, frozen(october)
  end

  test "the default policy closes exactly when the engine always did" do
    plan = budget(created: Time.utc(2026, 11, 1))
    assert_equal 0, history(Date.new(2026, 11, 30), P.build).close_due_periods(plan).size
    assert_equal 1, history(Date.new(2026, 12, 1), P.build).close_due_periods(plan).size
  end

  test "the default policy (O4 undecided): a late import after the close is on record and changes no figure anyone has seen" do
    plan = budget(created: Time.utc(2026, 11, 1))
    spend(-30, Date.new(2026, 11, 5))
    travel_to(Time.utc(2026, 12, 1, 8)) { assert_equal 1, maintain(Date.new(2026, 12, 1), P.build)[:closed_periods] }
    november = Finance::BudgetPeriod.find_by!(budget_id: plan.id)
    original = frozen(november)
    carried = history(Date.new(2026, 12, 2), P.build).current(plan)[:carried_in]

    spend(-90, Date.new(2026, 11, 28), at: Time.utc(2026, 12, 6, 9))
    travel_to(Time.utc(2026, 12, 7, 8)) { assert_equal 1, maintain(Date.new(2026, 12, 7), P.build)[:restatements] }

    assert_equal original, frozen(november)
    noted = november.restatements.sole
    assert_equal ["late_transactions", false], [noted.reason, noted.applied]
    assert_equal [30.to_d, 70.to_d], [november.effective_spent, november.effective_carry_out]
    assert_equal carried, history(Date.new(2026, 12, 7), P.build).current(plan)[:carried_in]
    assert_nil history(Date.new(2026, 12, 7), P.build).closed_records(plan).sole[:restated]
  end

  test "time zones: a period closes on the person's own first day, and a late entry is judged by its own date" do
    auckland = create(:onboarded_user, usage_region: "US", time_zone: "Auckland")
    los_angeles = create(:onboarded_user, usage_region: "US", time_zone: "Pacific Time (US & Canada)")
    plans = [auckland, los_angeles].map do |person|
      person.finance_budgets.create!(period: "month", amount: 100, rollover_policy: {"mode" => "both"}).tap { |row| row.update_columns(created_at: Time.utc(2026, 11, 2)) }
    end
    travel_to(Time.utc(2026, 12, 1, 5)) do # 18:00 on Dec 1 in Auckland, 21:00 on Nov 30 in Los Angeles
      assert_equal [Date.new(2026, 12, 1), Date.new(2026, 11, 30)], [auckland.finance_today, los_angeles.finance_today]
      assert_equal 1, Finance::BudgetMaintenanceJob.maintain(auckland)[:closed_periods]
      assert_equal 0, Finance::BudgetMaintenanceJob.maintain(los_angeles)[:closed_periods]
    end
    travel_to(Time.utc(2026, 12, 1, 9)) { assert_equal 1, Finance::BudgetMaintenanceJob.maintain(los_angeles)[:closed_periods] }
    assert_equal [[Date.new(2026, 11, 1), Date.new(2026, 11, 30)]] * 2, plans.map { |row| Finance::BudgetPeriod.where(budget_id: row.id).pluck(:starts_on, :ends_on).sole }
  end

  test "custom periods: a pay-day month and a yearly budget close and restate on their own windows" do
    Finance::Book.default_for(@user).update!(month_start_day: 25)
    payday = budget(created: Time.utc(2026, 10, 25))
    yearly = budget(created: Time.utc(2025, 3, 1), period: "year", category: "Shopping", amount: 1200)
    spend(-40, Date.new(2026, 11, 20))
    spend(-300, Date.new(2025, 6, 1), category: "Shopping")
    travel_to(Time.utc(2026, 12, 1, 8)) { maintain(Date.new(2026, 12, 1)) }
    assert_equal [[Date.new(2026, 10, 25), Date.new(2026, 11, 24), 40.to_d]], Finance::BudgetPeriod.where(budget_id: payday.id).pluck(:starts_on, :ends_on, :spent)
    assert_equal [[Date.new(2025, 1, 1), Date.new(2025, 12, 31), 300.to_d, 900.to_d]], Finance::BudgetPeriod.where(budget_id: yearly.id).pluck(:starts_on, :ends_on, :spent, :carry_out)

    late = Time.utc(2026, 12, 2, 9)
    spend(-15, Date.new(2026, 11, 24), at: late) # the last day of the pay-day month
    spend(-25, Date.new(2026, 11, 25), at: late) # the first day of the next one: not a correction of the closed window
    spend(-100, Date.new(2025, 12, 31), category: "Shopping", at: late)
    travel_to(Time.utc(2026, 12, 3, 8)) { assert_equal 2, maintain(Date.new(2026, 12, 3))[:restatements] }
    assert_equal [55.to_d, 45.to_d], Finance::BudgetPeriod.find_by!(budget_id: payday.id).then { |row| [row.effective_spent, row.effective_carry_out] }
    assert_equal [400.to_d, 800.to_d], Finance::BudgetPeriod.find_by!(budget_id: yearly.id).then { |row| [row.effective_spent, row.effective_carry_out] }
    assert_equal 800.to_d, history(Date.new(2026, 12, 3)).current(yearly)[:carried_in]
  end

  test "a refund found later and a deleted entry are corrections too" do
    plan = budget(created: Time.utc(2026, 11, 1))
    kept = spend(-60, Date.new(2026, 11, 5))
    gone = spend(-20, Date.new(2026, 11, 6))
    travel_to(Time.utc(2026, 12, 1, 8)) { maintain(Date.new(2026, 12, 1)) }
    spend(25, Date.new(2026, 11, 20), kind: "refund", at: Time.utc(2026, 12, 2, 9))
    travel_to(Time.utc(2026, 12, 3, 8)) { maintain(Date.new(2026, 12, 3)) }
    travel_to(Time.utc(2026, 12, 4, 9)) { gone.update!(excluded: true) }
    travel_to(Time.utc(2026, 12, 5, 8)) { maintain(Date.new(2026, 12, 5)) }
    november = Finance::BudgetPeriod.find_by!(budget_id: plan.id)
    assert_equal [["late_transactions", 55.to_d, 45.to_d], ["transaction_corrections", 35.to_d, 65.to_d]], november.restatements.map { |r| [r.reason, r.spent, r.carry_out] }
    assert_equal [80.to_d, 20.to_d], [november.spent, november.carry_out]
    assert kept.reload.persisted?
  end

  test "restatements go with their budget and nothing else is written" do
    plan = budget(created: Time.utc(2026, 11, 1))
    spend(-30, Date.new(2026, 11, 5))
    travel_to(Time.utc(2026, 12, 1, 8)) { maintain(Date.new(2026, 12, 1)) }
    spend(-10, Date.new(2026, 11, 28), at: Time.utc(2026, 12, 2, 9))
    assert_no_difference [-> { Finance::Transaction.count }, -> { Finance::BudgetPeriod.count }, -> { Finance::BudgetRevision.count }] do
      travel_to(Time.utc(2026, 12, 3, 8)) { maintain(Date.new(2026, 12, 3)) }
    end
    assert_equal 1, Finance::BudgetPeriodRestatement.where(budget_id: plan.id).count
    plan.destroy!
    assert_equal 0, Finance::BudgetPeriodRestatement.where(budget_id: plan.id).count
  end
end
