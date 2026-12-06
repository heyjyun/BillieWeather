require "test_helper"

# Website side of the Budget platform-parity fixture (spec §22, §23; docs/progress/BUDGET_PLATFORM_PARITY.md).
# packages/finance-core/fixtures/budget-platform-parity.json is also run through the device's SQLite book by
# clients/universal/test/budgetPlatformParity.test.ts; both must reach the fixture's exact results, so Web
# (Local Dev, Cloud Dev, Production) and the Tauri apps (Dev Mac, Stable Mac, Windows) never disagree.
class Finance::BudgetPlatformParityTest < ActiveSupport::TestCase
  FIXTURE = JSON.parse(Rails.root.join("packages/finance-core/fixtures/budget-platform-parity.json").read)
  CODED = %w[over_limit over_percent invalid_transfer not_for_method not_balanced].freeze

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @user.finance_profile&.update!(currency: FIXTURE.fetch("currency"))
    Finance::Book.default_for(@user).update!(month_start_day: FIXTURE.fetch("monthStartDay"))
    @actions = Finance::BudgetActions.new(@user)
    @on = Date.iso8601(FIXTURE.fetch("asOf"))
    account = Finance::BankAccount.create!(user: @user, identity_key: "e" * 64, bank_name: "ZXQ Parity Bank", name: "ZXQ Parity Checking",
      currency: FIXTURE.fetch("currency"), last4: "4321", kind: "cash")
    @projects = {}
    FIXTURE.fetch("entries").each do |entry|
      project = (@projects[entry["project"]] ||= Finance::Project.create!(user: @user, name: entry["project"])) if entry["project"]
      amount = BigDecimal(entry.fetch("amount"))
      Finance::Transaction.create!(user: @user, bank_account: account, entry_origin: "manual", kind: entry.fetch("kind"),
        amount: (entry.fetch("kind") == "expense") ? -amount : amount, booked_on: Date.iso8601(entry.fetch("on")),
        description: "ZXQ #{entry.fetch("key")}", category: entry.fetch("category"), category_source: "user", project: project)
    end
  end

  def scope(text)
    text.start_with?("project:") ? "project:#{@projects.fetch(text.delete_prefix("project:")).id}" : text
  end

  def create_budget(budget)
    @actions.create(scope: scope(budget.fetch("scope")), period: budget.fetch("period"), amount: budget.fetch("amount"),
      alert_percent: budget.fetch("alert"), planning_method: budget.fetch("method"))
  end

  def created
    @created ||= FIXTURE.fetch("budgets").to_h { |budget| [budget.fetch("key"), create_budget(budget).tap { |result| assert result.ok, result.errors.inspect }.budget] }
  end

  test "computes the same periods, spending net of refunds, remaining amounts and levels as the device" do
    created
    statuses = @actions.query(on: @on).to_h { |row| [row[:budget].id, row[:status]] }
    FIXTURE.fetch("budgets").each do |budget|
      record = created.fetch(budget.fetch("key")).reload
      assert_equal [budget["key"], budget["method"], budget["lifecycle"]], [budget["key"], record[:method], record.status]
      status = statuses.fetch(record.id)
      expected = budget.fetch("status")
      assert_equal [budget["key"], expected["from"], expected["to"], BigDecimal(expected["spent"]), BigDecimal(expected["remaining"]), expected["level"], 0],
        [budget["key"], status[:from].iso8601, status[:to].iso8601, status[:spent], status[:remaining], status[:level], status[:missing]]
    end
  end

  test "rejects the same invalid budgets as the device and writes nothing" do
    count = created.size
    FIXTURE.fetch("createRejections").each do |rejection|
      result = create_budget(rejection)
      assert_not result.ok, rejection.fetch("why")
    end
    assert_equal count, @user.finance_budgets.count
  end

  def message?(result, code)
    [I18n.t("budget_planning.#{code}", default: ""), I18n.t("budget_planning.issues.#{code}", default: "")].reject(&:empty?).any? { |text| result.errors.any? { |error| error.start_with?(text) } }
  end

  FIXTURE.fetch("plans").each do |sequence|
    test "applies the same #{sequence.fetch("budget")} plan operations, refusals and revision history as the device" do
      budget = created.fetch(sequence.fetch("budget"))
      outcomes = sequence.fetch("ops").map do |op|
        result = case op.fetch("op")
        when "allocate" then @actions.allocate(budget.id, label: op["label"], amount: op["amount"])
        when "transfer" then @actions.transfer(budget.id, from_label: op["from"], to_label: op["to"], amount: op["amount"])
        when "percentage" then @actions.percentage(budget.id, label: op["label"], percent: op["percent"])
        when "goal" then @actions.set_goal(budget.id, target_amount: op["target"], target_date: op["date"], frequency: op["frequency"])
        when "contributed" then @actions.goal_contribution(budget.id, amount: op["amount"])
        when "transition" then @actions.transition_status(budget.id, status: op["status"], reason: op["reason"])
        when "forecast" then @actions.forecast(budget.id, inputs: op["inputs"])
        when "forecast_line" then @actions.forecast_line(budget.id, label: op["label"], amount: op["amount"], kind: op["kind"], category: op["category"])
        when "remove" then @actions.remove_allocation(budget.id, label: op["label"])
        when "components" then @actions.set_components(budget.id, components: op["components"])
        when "update" then @actions.update(budget.id, amount: op["amount"])
        end
        next "ok" if result.ok
        (CODED.include?(op["expect"]) && CODED.find { |code| message?(result, code) }) || "rejected"
      end
      assert_equal sequence.fetch("ops").map { |op| op.fetch("expect") }, outcomes

      final = sequence.fetch("final")
      budget.reload
      goal = budget.goal
      actual = {
        method: budget[:method], status: budget.status, amount: budget.amount,
        allocations: budget.allocations.to_h { |row| [row.label, row.planned_amount] },
        percentages: budget.method_inputs.fetch("percentages", {}).transform_values { |value| BigDecimal(value) },
        goal: goal && {target: goal.target_amount, date: goal.target_date&.iso8601, frequency: goal.frequency},
        contributed: budget.method_inputs["contributed"]&.then { |value| BigDecimal(value) },
        revisions: budget.revisions.count { |revision| revision.snapshot["operation"] != "update" }
      }
      expected = {
        method: final["method"], status: final["status"], amount: BigDecimal(final["amount"]),
        allocations: final["allocations"].transform_values { |value| BigDecimal(value) },
        percentages: final["percentages"].transform_values { |value| BigDecimal(value) },
        goal: final["goal"] && {target: BigDecimal(final.dig("goal", "target")), date: final.dig("goal", "date"), frequency: final.dig("goal", "frequency")},
        contributed: final["contributed"]&.then { |value| BigDecimal(value) },
        revisions: final["planRevisions"]
      }
      assert_equal expected, actual
    end
  end
end
