require "test_helper"

# The Web Budgets homepage's own backend (GET /app/budgets.json, read by clients/universal/web/budgetsBackend.ts)
# reports the shared platform-parity fixture exactly as the device book does
# (clients/universal/test/budgetPlatformParity.test.ts), and hands the bundle same-origin endpoints only, so
# Local Dev, Cloud Dev and Production Web each talk to their own server (spec §22, §23;
# docs/progress/BUDGET_PLATFORM_PARITY.md).
class BudgetPlatformParityWebTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  FIXTURE = JSON.parse(Rails.root.join("packages/finance-core/fixtures/budget-platform-parity.json").read)

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @user.finance_profile&.update!(currency: FIXTURE.fetch("currency"))
    Finance::Book.default_for(@user).update!(month_start_day: FIXTURE.fetch("monthStartDay"))
    sign_in @user
    account = Finance::BankAccount.create!(user: @user, identity_key: "f" * 64, bank_name: "ZXQ Parity Bank", name: "ZXQ Parity Wallet",
      currency: FIXTURE.fetch("currency"), last4: "4321", kind: "cash")
    projects = {}
    FIXTURE.fetch("entries").each do |entry|
      project = (projects[entry["project"]] ||= Finance::Project.create!(user: @user, name: entry["project"])) if entry["project"]
      amount = BigDecimal(entry.fetch("amount"))
      Finance::Transaction.create!(user: @user, bank_account: account, entry_origin: "manual", kind: entry.fetch("kind"),
        amount: (entry.fetch("kind") == "expense") ? -amount : amount, booked_on: Date.iso8601(entry.fetch("on")),
        description: "ZXQ #{entry.fetch("key")}", category: entry.fetch("category"), category_source: "user", project: project)
    end
    FIXTURE.fetch("budgets").each do |budget|
      scope = budget.fetch("scope")
      scope = "project:#{projects.fetch(scope.delete_prefix("project:")).id}" if scope.start_with?("project:")
      post finance_budgets_path(format: :json), params: {budget: {scope: scope, period: budget.fetch("period"), amount: budget.fetch("amount"),
                                                                  alert_percent: budget.fetch("alert"), planning_method: budget.fetch("method")}}, as: :json
      assert_response :created
    end
  end

  cents = ->(decimal) { (BigDecimal(decimal) * 100).to_i }

  test "the homepage payload reports the fixture's periods, spending, remaining amounts and levels" do
    get finance_budgets_path(format: :json, on: FIXTURE.fetch("asOf"))
    assert_response :success
    rows = response.parsed_body.fetch("budgets")
    assert_equal FIXTURE.fetch("budgets").size, rows.size
    FIXTURE.fetch("budgets").each do |budget|
      row = rows.find { |candidate| candidate["period"] == budget["period"] && candidate["amount_cents"] == cents.call(budget["amount"]) }
      assert row, budget["key"]
      expected = budget.fetch("status")
      assert_equal [budget["key"], expected["from"], expected["to"], cents.call(expected["spent"]), cents.call(expected["remaining"]), expected["level"], 0, budget["method"], budget["lifecycle"]],
        [budget["key"], row["from"], row["to"], row["spent_cents"], row["remaining_cents"], row["level"], row["missing"], row["method"], row["status"]]
    end
  end

  test "the homepage host gives the bundle same-origin endpoints only" do
    get finance_budgets_path
    assert_response :success
    host = Nokogiri::HTML(response.body).at_css("#budgets-home[data-page]")
    assert host, "the Budgets homepage host element"
    payload = JSON.parse(host["data-page"])
    endpoints = payload.fetch("endpoints")
    assert endpoints.any?
    endpoints.each_value { |path| assert_match %r{\A/(?!/)}, path, "endpoint must be a same-origin path: #{path}" }
  end
end
