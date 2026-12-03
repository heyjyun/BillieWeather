require "test_helper"

class Finance::BudgetTemplateTest < ActiveSupport::TestCase
  DRAFTS = JSON.parse(File.read(Rails.root.join("packages/finance-core/fixtures/budget-template-drafts.json")))

  test "the system library is the shared data file, with every category and method" do
    library = Finance::BudgetTemplate.system_templates
    assert_operator library.size, :>=, 37
    assert_equal Finance::BudgetTemplate::CATEGORIES.sort, library.map { |t| t["category"] }.uniq.sort
    assert_equal Finance::Domain::BUDGET_METHODS.sort, library.map { |t| t["recommendedMethod"] }.uniq.sort
    library.each do |t|
      assert_includes Finance::Domain::BUDGET_PERIOD_KINDS, t["recommendedPeriod"], t["id"]
      assert_includes Finance::Domain::BUDGET_VIEWS, t["recommendedView"], t["id"]
    end
  end

  test "system drafts equal the TypeScript templateDraft output for every template" do
    ctx = DRAFTS["context"]
    Finance::BudgetTemplate.system_templates.each do |template|
      draft = Finance::BudgetTemplate.system_draft(template, today: Date.iso8601(ctx["today"]), currency: ctx["currency"], month_start_day: ctx["monthStartDay"])
      assert_equal DRAFTS["drafts"].fetch(template["id"]), JSON.parse(draft.to_json), template["id"]
    end
  end

  test "search matches the TypeScript ranking for the spec's examples" do
    top = ->(q) { Finance::BudgetTemplate.search(q).first&.dig(:template, "id") }
    assert_equal "international_trip", top.call("japan trip")
    assert_equal "electronics_purchase", top.call("new laptop")
    assert_equal "travel", Finance::BudgetTemplate.search("vacation").first[:template]["category"]
    assert_equal "road_trip", top.call("I'm planning a road trip with friends")
    assert_equal "rent", top.call("家賃")
    assert_equal "wedding", top.call("ＢＯＤＡ")
    assert_equal [], Finance::BudgetTemplate.search("zzz_not_a_real_thing")
  end

  test "saving a budget keeps its full structure and the legacy draft keeps working" do
    user = create(:onboarded_user, usage_region: "US")
    budget = user.finance_budgets.create!(period: "month", category: "Food & dining", amount: 400, alert_percent: 75)
    budget[:method] = "category"
    budget.save!
    budget.allocations.create!(label: "Groceries", category: "Food & dining", planned_amount: 300, kind: "spending")
    template = Finance::BudgetTemplate.from_budget(budget.reload)
    template.name = "Food plan"
    template.save!
    plan = template.reload.plan
    assert_equal "category", plan["method"]
    assert_equal({"kind" => "month"}, plan["period"])
    assert_equal [["Groceries", 30000]], plan["allocations"].map { |a| [a["label"], a["plannedMinor"]] }
    assert_equal({"scope" => "category:Food & dining", "amount" => "400.0", "alert_percent" => 75, "period" => "month", "planning_method" => "category"}, template.draft)
    assert_equal "personal:#{template.id}", plan["templateId"]
  end

  test "version-1 rows are upgraded on read" do
    user = create(:onboarded_user, usage_region: "US")
    template = Finance::BudgetTemplate.create!(user: user, category: "custom", name: "Old", recommended_method: "simple", recommended_period: "year",
      recommended_scope: {scope: "category:Shopping", amount: "12.5", alert_percent: 80})
    plan = template.plan
    assert_equal 1250, plan["amountMinor"]
    assert_equal ["Shopping"], plan.dig("scope", "include", "categories")
    assert_equal [80], plan.dig("notifications", "approachingThresholds")
  end

  test "custom templates from drafts are validated" do
    user = create(:onboarded_user, usage_region: "US")
    draft = Finance::BudgetTemplate.system_draft(Finance::BudgetTemplate.system_template("wedding"), today: Date.new(2026, 12, 3))
    ok = Finance::BudgetTemplate.from_draft(user, draft, name: "Our wedding", keywords: ["boda"])
    assert ok.save, ok.errors.full_messages.to_sentence
    assert_equal "custom_range", ok.recommended_period
    bad = Finance::BudgetTemplate.from_draft(user, draft.merge("method" => "astrology", "view" => "radar", "period" => {"kind" => "fortnight"}), name: "x")
    assert_not bad.valid?
    assert bad.errors.key?(:recommended_method)
    assert_not Finance::BudgetTemplate.from_draft(user, draft, name: "x", keywords: [""]).valid?
    copy = ok.duplicate
    assert copy.save
    assert_equal "Our wedding (copy)", copy.name
    assert_equal ok.plan.except("templateId"), copy.plan.except("templateId")
  end
end
