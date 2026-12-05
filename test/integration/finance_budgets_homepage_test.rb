require "test_helper"

# The Budgets homepage host (spec §3): /app/budgets mounts the shared Universal page (public/budgets.js)
# from a data-page JSON payload, keeps a functionally complete no-JS fallback without a permanently
# displayed creation form, and exposes JSON responses for create/update/destroy/list. Cross-user access
# is a 404; invalid params are a 422 with the model's errors; JSON writes need the CSRF token.
class FinanceBudgetsHomepageTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @other = create(:onboarded_user, usage_region: "US")
    sign_in @user
  end

  def payload
    JSON.parse(css_select("#budgets-home").first["data-page"])
  end

  test "the HTML route ships the mount host, bundle, stylesheet and initial data" do
    get finance_budgets_path
    assert_response :success
    assert_select "#budgets-home [data-budgets-root]", count: 1
    assert_select "#budgets-home [data-budgets-fallback]", count: 1
    assert_select "script[src^='/budgets.js']", count: 1
    assert_select "link[href^='/budgets.css']", count: 1
    data = payload
    assert_equal [], data.fetch("budgets")
    assert_equal finance_budgets_path(format: :json), data.dig("endpoints", "list")
    assert_equal finance_budget_path("__ID__", format: :json), data.dig("endpoints", "update")
    assert_equal finance_budget_template_path("__ID__", format: :json), data.dig("endpoints", "template")
    assert_equal %w[month year], data.fetch("periods").map { |period| period["value"] }
    assert_equal "", data.fetch("scopes").first["value"]
    assert(data.fetch("scopes").any? { |scope| scope["value"] == "category:Food & dining" })
  end

  test "the fallback has no permanently displayed creation form: it lives in a closed New budget disclosure" do
    get finance_budgets_path
    assert_select "#budgets-home [data-budgets-fallback] a[href=?]", finance_budgets_path(new: 1, anchor: "budget-new")
    assert_select "details#budget-new:not([open]) form[action=?]", finance_budgets_path
    %w[scope period planning_method amount alert_percent].each do |field|
      assert_select "details#budget-new [name=?]", "budget[#{field}]"
    end
    get finance_budgets_path(new: 1)
    assert_select "details#budget-new[open]"
  end

  test "a personal template or a suggested amount opens the create flow pre-filled" do
    budget = Finance::Budget.create!(user: @user, period: "year", category: "Food & dining", amount: 1200, alert_percent: 80)
    template = Finance::BudgetTemplate.from_budget(budget).tap { |t| t.update!(name: "Food plan") }
    get finance_budgets_path(template_id: template.id)
    assert_select "details#budget-new[open] select[name='budget[scope]'] option[selected][value=?]", "category:Food & dining"
    assert_equal "category:Food & dining", payload.dig("draft", "scope")
    assert_equal "Food plan", payload.fetch("templates").sole["name"]
    get finance_budgets_path(suggestion: "25000")
    assert_select "details#budget-new[open] input[name='budget[amount]'][value=?]", "250.0"
  end

  test "W11: duplicating an existing budget prefills the create flow from its scope, period, method and amount" do
    project = Finance::Project.create!(user: @user, name: "Renovation")
    source = Finance::BudgetActions.new(@user).create(scope: "project:#{project.id}", period: "year", amount: "500", alert_percent: 85, planning_method: "envelope").budget
    get finance_budgets_path(duplicate_id: source.id)
    assert_select "details#budget-new[open] select[name='budget[scope]'] option[selected][value=?]", "project:#{project.id}"
    assert_select "details#budget-new[open] select[name='budget[planning_method]'] option[selected][value=?]", "envelope"
    assert_select "details#budget-new[open] input[name='budget[amount]'][value=?]", "500.0"
    assert_select "#budget-table a[href=?]", finance_budgets_path(duplicate_id: source.id, new: 1, anchor: "budget-new")

    theirs = Finance::Budget.create!(user: @other, period: "month", amount: 100, alert_percent: 90)
    get finance_budgets_path(duplicate_id: theirs.id)
    assert_response :not_found
  end

  test "budgets, the plan panel and history are in the page; the plan stays outside the fallback" do
    budget = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    Finance::BudgetActions.new(@user).allocate(budget.id, label: "Groceries", amount: "60")
    get finance_budgets_path(plan: budget.id)
    assert_response :success
    row = payload.fetch("budgets").sole
    assert_equal budget.id.to_s, row["id"]
    assert_equal 10_000, row["amount_cents"]
    assert_equal "ok", row["level"]
    assert_equal budget.id.to_s, payload["plan_id"]
    assert_equal "allocate", payload.fetch("history").first["operation"]
    assert_select "#budgets-home > [data-budgets-plan=?] #budget-plan", budget.id.to_s
    assert_select "#budgets-home [data-budgets-fallback] #budget-plan", count: 0
    assert_select "#budgets-home [data-budgets-fallback] #budget-table form[action=?]", finance_budget_path(budget)
  end

  test "another user's plan is a 404" do
    theirs = Finance::Budget.create!(user: @other, period: "month", amount: 100, alert_percent: 90)
    get finance_budgets_path(plan: theirs.id)
    assert_response :not_found
  end

  test "JSON list returns only the signed-in person's budgets, without endpoints" do
    Finance::Budget.create!(user: @user, period: "month", amount: 100, alert_percent: 90)
    Finance::Budget.create!(user: @other, period: "month", amount: 999, alert_percent: 90)
    get finance_budgets_path(format: :json)
    assert_response :success
    body = response.parsed_body
    assert_equal [10_000], body.fetch("budgets").map { |row| row["amount_cents"] }
    assert_nil body["endpoints"]
  end

  test "JSON create returns the budget with its status; invalid params are 422 with errors" do
    post finance_budgets_path(format: :json), params: {budget: {scope: "category:Food & dining", period: "month", amount: "1250.5", alert_percent: "75", planning_method: "zero_based"}}, as: :json
    assert_response :created
    created = response.parsed_body.fetch("budget")
    assert_equal 125_050, created["amount_cents"]
    assert_equal "zero_based", created["method"]
    assert_equal 75, created["alert_percent"]

    post finance_budgets_path(format: :json), params: {budget: {scope: "", period: "month", amount: "-5"}}, as: :json
    assert_response :unprocessable_entity
    assert response.parsed_body.fetch("errors").any?

    post finance_budgets_path(format: :json), params: {budget: {scope: "", period: "month", amount: "5", planning_method: "astrology"}}, as: :json
    assert_response :unprocessable_entity
    assert_equal 1, @user.finance_budgets.count
  end

  test "JSON update and destroy; another user's budget is a 404 for both" do
    budget = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    patch finance_budget_path(budget, format: :json), params: {budget: {period: "year", amount: "250", alert_percent: "70"}}, as: :json
    assert_response :ok
    assert_equal "year", response.parsed_body.dig("budget", "period")
    assert_equal 25_000, budget.reload.amount.to_d * 100

    patch finance_budget_path(budget, format: :json), params: {budget: {amount: "0"}}, as: :json
    assert_response :unprocessable_entity
    assert_equal 250, budget.reload.amount

    patch finance_budget_path(budget, format: :json), params: {budget: {operation: "allocate", label: "Groceries", amount: "40"}}, as: :json
    assert_response :ok
    assert_equal ["Groceries"], budget.allocations.pluck(:label)

    theirs = Finance::Budget.create!(user: @other, period: "month", amount: 100, alert_percent: 90)
    patch finance_budget_path(theirs, format: :json), params: {budget: {amount: "1"}}, as: :json
    assert_response :not_found
    delete finance_budget_path(theirs, format: :json), as: :json
    assert_response :not_found
    assert Finance::Budget.exists?(theirs.id)

    delete finance_budget_path(budget, format: :json), as: :json
    assert_response :no_content
    assert_not Finance::Budget.exists?(budget.id)
  end

  test "W7: a period_override operation sets a one-off amount for the current period only, and renders in the plan panel" do
    budget = Finance::Budget.create!(user: @user, period: "month", amount: 100, alert_percent: 90)
    starts_on = Finance::BudgetHistory.new(@user).current(budget)[:from]
    patch finance_budget_path(budget, format: :json), params: {budget: {operation: "period_override", starts_on: starts_on.iso8601, amount: "400"}}, as: :json
    assert_response :ok
    assert_equal 100.to_d, budget.reload.amount, "the recurring plan amount is untouched"
    get finance_budgets_path(plan: budget.id)
    assert_select "#budget-plan input[name='budget[amount]'][value='400.0']"

    patch finance_budget_path(budget, format: :json), params: {budget: {operation: "period_override", starts_on: (starts_on - 400).iso8601, amount: "400"}}, as: :json
    assert_response :unprocessable_entity
  end

  test "W5: a view operation persists the display view, exposed in the JSON payload; an unknown view is refused" do
    budget = Finance::Budget.create!(user: @user, period: "month", amount: 100, alert_percent: 90)
    get finance_budgets_path(format: :json)
    assert_equal "card", response.parsed_body.fetch("budgets").sole["view"], "the default before any preference is set"

    patch finance_budget_path(budget, format: :json), params: {budget: {operation: "view", view: "timeline"}}, as: :json
    assert_response :ok
    assert_equal "timeline", response.parsed_body.dig("budget", "view")
    get finance_budgets_path(format: :json)
    assert_equal "timeline", response.parsed_body.fetch("budgets").sole["view"]

    patch finance_budget_path(budget, format: :json), params: {budget: {operation: "view", view: "astrology"}}, as: :json
    assert_response :unprocessable_entity
    assert_equal "timeline", budget.reload.view_preference
  end

  test "W12: a tag or account scope shows up in the scope options and in the created budget's label" do
    tag = Finance::Tag.create!(user: @user, name: "Business trip")
    account = Finance::BankAccount.create!(user: @user, identity_key: "a" * 64, bank_name: "Bank", name: "Checking", currency: "USD", last4: "1234", kind: "cash")
    get finance_budgets_path(format: :json)
    scopes = response.parsed_body.fetch("scopes")
    assert_includes scopes.map { |s| s["value"] }, "tag:#{tag.id}"
    assert_includes scopes.map { |s| s["value"] }, "account:#{account.id}"

    post finance_budgets_path(format: :json), params: {budget: {scope: "tag:#{tag.id}", period: "month", amount: "100"}}, as: :json
    assert_response :created
    assert_equal "Tags: Business trip", response.parsed_body.dig("budget", "label")

    # index_finance_budgets_on_scope is user_id/period/category/project_id only -- it predates scope_rules
    # (20261204010000) and does not distinguish compound scopes, so two scope_rules budgets sharing a period
    # still collide as "duplicate". The fix (docs/handoff/budget-engine/migrations/20261204010100) is drafted
    # but marked not-strictly-additive, pending Director/owner review, so period differs here to avoid it.
    post finance_budgets_path(format: :json), params: {budget: {scope: "account:#{account.id}", period: "year", amount: "50"}}, as: :json
    assert_response :created
    assert_equal "Account: Checking", response.parsed_body.dig("budget", "label")
  end

  test "an unknown plan operation is a 400" do
    budget = Finance::Budget.create!(user: @user, period: "month", amount: 100, alert_percent: 90)
    patch finance_budget_path(budget, format: :json), params: {budget: {operation: "teleport"}}, as: :json
    assert_response :bad_request
  end

  test "JSON endpoints require a signed-in person" do
    sign_out @user
    get finance_budgets_path(format: :json)
    assert_response :unauthorized
    post finance_budgets_path(format: :json), params: {budget: {scope: "", period: "month", amount: "5"}}, as: :json
    assert_response :unauthorized
    assert_equal 0, Finance::Budget.count
  end

  test "the plan panel renders a method-status section for every budgeting method, without raising" do
    Finance::Domain::BUDGET_METHODS.each do |method|
      project = Finance::Project.create!(user: @user, name: "Project #{method}")
      budget = Finance::BudgetActions.new(@user).create(scope: "project:#{project.id}", period: "month", amount: "100", planning_method: method).budget
      get finance_budgets_path(plan: budget.id)
      assert_response :success, "method #{method} failed to render"
      assert_select "#budget-plan .bw-method-status", count: 1
    end
  end

  test "W1: the Allocations form only shows for methods built from labeled lines; the Goal form is universal" do
    actions = Finance::BudgetActions.new(@user)
    category = actions.create(scope: "", period: "month", amount: "100", planning_method: "category").budget
    get finance_budgets_path(plan: category.id)
    assert_select "#budget-plan input[name='budget[operation]'][value=allocate]", count: 1
    assert_select "#budget-plan input[name='budget[operation]'][value=goal]", count: 1

    goal = actions.create(scope: "", period: "year", amount: "100", planning_method: "goal").budget
    get finance_budgets_path(plan: goal.id)
    assert_select "#budget-plan input[name='budget[operation]'][value=allocate]", count: 0
    assert_select "#budget-plan input[name='budget[operation]'][value=transfer]", count: 0
    assert_select "#budget-plan input[name='budget[operation]'][value=goal]", count: 1

    project = Finance::Project.create!(user: @user, name: "Percentage project")
    percentage = actions.create(scope: "project:#{project.id}", period: "month", amount: "100", planning_method: "percentage").budget
    get finance_budgets_path(plan: percentage.id)
    assert_select "#budget-plan input[name='budget[operation]'][value=allocate]", count: 0
    assert_select "#budget-plan input[name='budget[operation]'][value=percentage]", count: 1
    assert_select "#budget-plan input[name='budget[operation]'][value=forecast]", count: 0
  end

  test "W1: a percentage budget with an unavailable income basis shows the unavailable message, not a fabricated zero" do
    actions = Finance::BudgetActions.new(@user)
    budget = actions.create(scope: "", period: "month", amount: "100", planning_method: "percentage").budget
    actions.percentage(budget.id, label: "Rent", percent: "50")
    actions.set_funding_basis(budget.id, basis: "income")
    get finance_budgets_path(plan: budget.id)
    assert_response :success
    assert_select "#budget-plan", /#{Regexp.escape(I18n.t("budget_planning.issues.basis_unavailable"))}/
  end

  test "W1: a hybrid budget's method status only renders its own components' sections" do
    actions = Finance::BudgetActions.new(@user)
    budget = actions.create(scope: "", period: "month", amount: "100", planning_method: "hybrid").budget
    budget.update!(method_inputs: budget.method_inputs.merge("components" => %w[envelope percentage]))
    actions.percentage(budget.id, label: "Fun", percent: "40")
    get finance_budgets_path(plan: budget.id)
    assert_response :success
    assert_select "#budget-plan .bw-method-status" do
      assert_select ".bw-method-status-figures", {count: 2}, "expects exactly the envelope and percentage sections, not category/goal/limit/revenue_expense"
    end
  end

  test "W4: unread notifications appear in the JSON payload, dismissing removes them, and another user's notification id is a 404" do
    budget = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    notification = Finance::BudgetNotification.create!(user: @user, budget: budget, kind: "over_limit",
      dedupe_key: "budget:#{budget.id}:month:over_limit", period_starts_on: Date.current, payload: {"amount" => "25.00"})
    Finance::BudgetNotification.create!(user: @user, budget: budget, kind: "approaching_limit",
      dedupe_key: "budget:#{budget.id}:month:approaching_limit:80", period_starts_on: Date.current, payload: {"threshold" => 80},
      dismissed_at: Time.current, read_at: Time.current)

    get finance_budgets_path(format: :json)
    notifications = response.parsed_body.fetch("notifications")
    assert_equal [notification.id.to_s], notifications.map { |n| n["id"] }
    assert_equal({"id" => notification.id.to_s, "at" => notification.created_at.iso8601, "budget_label" => "Food & dining",
      "kind" => "over_limit", "payload" => {"amount" => "25.00"}}, notifications.first)

    theirs_budget = Finance::Budget.create!(user: @other, period: "month", amount: 50, alert_percent: 90)
    theirs = Finance::BudgetNotification.create!(user: @other, budget: theirs_budget, kind: "over_limit",
      dedupe_key: "budget:#{theirs_budget.id}:month:over_limit", period_starts_on: Date.current, payload: {"amount" => "5.00"})
    patch finance_budget_notification_path(theirs, format: :json)
    assert_response :not_found

    patch finance_budget_notification_path(notification, format: :json)
    assert_response :no_content
    get finance_budgets_path(format: :json)
    assert_equal [], response.parsed_body.fetch("notifications")
  end

  test "W4: the no-JS fallback shows an unread notification with a dismiss form, which removes it on submit" do
    budget = Finance::Budget.create!(user: @user, period: "month", category: "Food & dining", amount: 100, alert_percent: 90)
    notification = Finance::BudgetNotification.create!(user: @user, budget: budget, kind: "over_limit",
      dedupe_key: "budget:#{budget.id}:month:over_limit", period_starts_on: Date.current, payload: {"amount" => "25.00"})

    get finance_budgets_path
    assert_select "#budgets-home [data-budgets-fallback] .bh-notification", count: 1
    assert_select "#budgets-home [data-budgets-fallback] .bh-notification span", /Food & dining/
    assert_select "#budgets-home [data-budgets-fallback] form[action=?]", finance_budget_notification_path(notification)

    patch finance_budget_notification_path(notification)
    assert_redirected_to finance_budgets_path
    follow_redirect!
    assert_select "#budgets-home [data-budgets-fallback] .bh-notification", count: 0
  end

  test "W12: a named revenue/expense line can be added through the no-JS fallback and removed through the generic remove_allocation operation" do
    budget = Finance::BudgetActions.new(@user).create(scope: "", period: "month", amount: "1", planning_method: "revenue_expense").budget
    get finance_budgets_path(plan: budget.id)
    assert_select "#budget-plan input[name='budget[operation]'][value=forecast_line]", count: 1
    assert_select "#budget-plan select[name='budget[kind]'] option", count: 2

    patch finance_budget_path(budget, format: :json),
      params: {budget: {operation: "forecast_line", label: "Salary", amount: "4000", kind: "revenue", category: "Salary"}}, as: :json
    assert_response :success
    assert_equal [{label: "Salary", category: "Salary", kind: "revenue"}], budget.reload.allocations.map { |a| {label: a.label, category: a.category, kind: a.kind} }

    patch finance_budget_path(budget, format: :json), params: {budget: {operation: "remove_allocation", label: "Salary"}}, as: :json
    assert_response :success
    assert_empty budget.reload.allocations
  end

  test "JSON writes are refused without the CSRF token" do
    original = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true
    begin
      post finance_budgets_path(format: :json), params: {budget: {scope: "", period: "month", amount: "5"}}, as: :json
      assert_includes [403, 422], response.status
      assert_equal 0, @user.finance_budgets.count
    ensure
      ActionController::Base.allow_forgery_protection = original
    end
  end
end
