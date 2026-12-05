require "test_helper"

# The Feature Library catalog contract (packages/shared-types/schema/module-catalog.json), shared with
# the apps (clients/universal/test/modules.test.ts). Both replay the same preference cases.
class Finance::ModuleCatalogTest < ActiveSupport::TestCase
  FIXTURE = JSON.parse(File.read(Rails.root.join("packages/shared-types/fixtures/module-preference-cases.json")))
  CASES = FIXTURE.fetch("cases")

  CASES.each do |example|
    test "shared case: #{example["name"]}" do
      choices = Finance::ModuleCatalog.normalize(example["preferences"])
      order = Finance::ModuleCatalog.normalize_preferences_order(example["preferences"])
      assert_equal example["sidebar"], Finance::ModuleCatalog.sidebar_modules(choices, surface: example["surface"], order: order).map(&:id)
      assert_equal FIXTURE.dig("usable_by_surface", example["surface"]), Finance::ModuleCatalog.enabled_modules(surface: example["surface"]).map(&:id),
        "what can be used never depends on sidebar choices"
    end
  end

  FIXTURE.fetch("category_cases").each do |example|
    test "shared category case: #{example["name"]}" do
      choices = Finance::ModuleCatalog.normalize(example["preferences"])
      order = Finance::ModuleCatalog.normalize_preferences_order(example["preferences"])
      categories = Finance::ModuleCatalog.sidebar_categories(choices, surface: example["surface"], order: order)
      assert_equal example["categories"], categories.map { |group, definitions| [group, definitions.map(&:id)] }
      assert_equal categories.flat_map(&:last), Finance::ModuleCatalog.sidebar_modules(choices, surface: example["surface"], order: order),
        "the flat sidebar is the grouped one without headings"
    end
  end

  FIXTURE.fetch("move_category_cases").each do |example|
    test "shared category move: #{example["name"]}" do
      assert_equal example["result"], Finance::ModuleCatalog.move_category(example["order"], example["category"], example["index"])
    end
  end

  # Category structure (2026-12-02): the same cases as clients/universal/test/sidebarLayout.test.tsx.
  FIXTURE.fetch("layout_normalize_cases").each do |example|
    test "shared layout normalization: #{example["name"]}" do
      assert_equal example["result"], Finance::ModuleCatalog.normalize_layout(example["input"])
    end
  end

  FIXTURE.fetch("layout_category_cases").each do |example|
    test "shared layout categories: #{example["name"]}" do
      layout = Finance::ModuleCatalog.normalize_layout(example["layout"])
      categories = Finance::ModuleCatalog.arrange_categories(example["order"], layout)
      assert_equal example["categories"], categories.map { |group, definitions| [group, definitions.map(&:id), Finance::ModuleCatalog.category_name(group, layout)] }
    end
  end

  FIXTURE.fetch("layout_change_cases").each do |example|
    test "shared layout change: #{example["name"]}" do
      assert_equal example["result"], Finance::ModuleCatalog.change_layout(example["order"], example["layout"], example["change"])
    end
  end

  test "Tax Preparation is hidden by default; an existing explicit choice is kept; new accounts see Overview and AI Insight only" do
    assert_equal %w[overview ai_assistant], Finance::ModuleCatalog::MODULES.select(&:default_sidebar_visible).map(&:id)
    assert_equal %w[overview ai_assistant], Finance::ModuleCatalog.sidebar_modules({}).map(&:id)
    refute Finance::ModuleCatalog.sidebar_visible?("tax_preparation", {})
    shown = {"tax_preparation" => {"sidebar_visible" => true}}
    assert Finance::ModuleCatalog.sidebar_visible?("tax_preparation", shown), "a saved choice wins over the default"
    user = create(:onboarded_user, usage_region: "JP")
    Finance::ModulePreference.set!(user: user, module_key: "tax_preparation", sidebar_visible: true)
    assert_equal %w[overview ai_assistant tax_preparation], Finance::ModuleCatalog.sidebar_modules(Finance::ModuleCatalog.choices_for(user)).map(&:id)
  end

  test "category names: trimmed, whitespace collapsed, 1-40 characters, no control characters" do
    assert_equal "Travel plans", Finance::ModuleCatalog.normalize_category_name("  Travel \t plans ")
    assert_equal "旅行", Finance::ModuleCatalog.normalize_category_name("旅行")
    assert_equal "é" * 40, Finance::ModuleCatalog.normalize_category_name("é" * 40)
    assert_nil Finance::ModuleCatalog.normalize_category_name("é" * 41)
    assert_nil Finance::ModuleCatalog.normalize_category_name("a\u0000b")
    assert_nil Finance::ModuleCatalog.normalize_category_name("   ")
    assert_nil Finance::ModuleCatalog.normalize_category_name(nil)
  end

  test "at most 12 custom categories are kept and created" do
    custom = (1..13).map { |n| {"id" => "custom_#{("a".ord + n).chr * 8}", "name" => "C#{n}"} }
    assert_equal 12, Finance::ModuleCatalog.normalize_layout({"custom" => custom})["custom"].length
    full = {"custom" => custom.first(12)}
    assert_equal 12, Finance::ModuleCatalog.change_layout([], full, {"type" => "create", "id" => "custom_zzzzzzzz", "name" => "More"})["layout"]["custom"].length
  end

  test "Tax is an independent category with six modules, never part of AI Insight or limited by region" do
    assert_equal %w[intelligence financial analytics tax add_sync system], Finance::ModuleCatalog::GROUPS
    tax = Finance::ModuleCatalog.find("tax_preparation")
    assert_equal "tax", tax.group
    assert_equal "finance_tax_preparation", tax.route
    assert tax.available?("web")
    assert tax.available?("app"), "Tax Preparation is a native page in the apps (2026-12-02)"
    assert_equal "taxPreparation", tax.destination["app"]
    refute tax.default_sidebar_visible, "new accounts start with Financial Overview and AI Insight only"
    assert_equal "tax_preparation", Finance::ModuleCatalog.module_for_controller("tax_preparation")
    refute Finance::ModuleCatalog::WEB_TABS.key?("ai_assistant"), "Tax Preparation is no longer a tab of AI Insight"
    tax_ids = %w[tax_overview tax_profile tax_planning tax_preparation tax_advisor tax_filing]
    assert_equal tax_ids, Finance::ModuleCatalog::MODULES.select { |definition| definition.group == "tax" }.map(&:id)
    tax_ids.each do |id|
      definition = Finance::ModuleCatalog.find(id)
      assert definition.available?("web"), "#{id} works on the website"
      assert definition.available?("app"), "#{id} is a native page in the apps"
      refute definition.default_sidebar_visible, "#{id} is not shown to new accounts by default"
      assert_equal id, Finance::ModuleCatalog.module_for_controller(id)
    end
    planned = Finance::ModuleCatalog::PLANNED_MODULE_IDS.fetch("tax")
    assert_equal 4, planned.length
    assert_empty planned & Finance::ModuleCatalog::IDS, "planned modules are never listed, stored or routed"
    assert planned.all? { |id| id.match?(Finance::ModuleCatalog::ID_FORMAT) }
  end

  test "the catalog lists the approved modules; two start in the sidebar (catalog version 7)" do
    assert_equal %w[overview ai_assistant transactions accounts fixed_assets categories budgets recurring reports forecast tax_overview tax_profile tax_planning tax_preparation tax_advisor tax_filing financial_data_hub data_management ledgers goals household multi_currency], Finance::ModuleCatalog::IDS
    assert_equal %w[overview ai_assistant], Finance::ModuleCatalog::MODULES.select(&:default_sidebar_visible).map(&:id)
    refute Finance::ModuleCatalog::MODULES.first.respond_to?(:default_enabled), "sidebar defaults are not called 'enabled'"
    refute_includes Finance::ModuleCatalog::IDS, "settings"
    assert_equal ["settings"], Finance::ModuleCatalog::SCHEMA.fetch("system_entries").map { |entry| entry["id"] }
  end

  test "coming-soon modules have no website page; available ones name a real route" do
    Finance::ModuleCatalog::MODULES.each do |definition|
      if definition.available?
        assert Rails.application.routes.url_helpers.respond_to?("#{definition.route}_path"), "#{definition.id}: #{definition.route}"
      else
        assert_nil definition.route, definition.id
      end
    end
    assert_equal %w[ledgers goals household multi_currency], Finance::ModuleCatalog::MODULES.select(&:coming_soon?).map(&:id)
    assert Finance::ModuleCatalog.find("fixed_assets").available?, "Fixed Assets is built on the website"
    assert Finance::ModuleCatalog.find("fixed_assets").available?("app"), "the native app opens its private asset register"
  end

  test "platform status: built modules are usable everywhere they are built; Forecast is website-only" do
    assert_equal %w[overview ai_assistant transactions accounts fixed_assets categories budgets recurring reports forecast tax_overview tax_profile tax_planning tax_preparation tax_advisor tax_filing financial_data_hub data_management], Finance::ModuleCatalog.enabled_modules.map(&:id)
    forecast = Finance::ModuleCatalog.find("forecast")
    assert forecast.available?("web")
    assert forecast.unsupported?("app"), "not built in the app: 'unsupported', not 'coming soon' and not switched off"
    refute forecast.coming_soon?("app")
    %w[ledgers goals household multi_currency].each do |id|
      definition = Finance::ModuleCatalog.find(id)
      assert %w[web app].all? { |surface| definition.coming_soon?(surface) }, id
    end
    assert_equal %w[available coming_soon unsupported], Finance::ModuleCatalog::SCHEMA.fetch("availability_states")
  end

  test "removed financial services are not in the catalog" do
    %w[investments investment brokerage loans credit_score payments remittance cards fx_trading].each do |id|
      assert_nil Finance::ModuleCatalog.find(id), id
    end
  end

  test "every finance controller belongs to a module or is a system page" do
    Rails.application.eager_load!
    names = Finance::BaseController.descendants.map(&:controller_name).uniq.sort
    unmapped = names - Finance::ModuleCatalog::CONTROLLER_MODULES.keys - Finance::ModuleCatalog::SYSTEM_CONTROLLERS
    assert_empty unmapped, "map these controllers in Finance::ModuleCatalog::CONTROLLER_MODULES or SYSTEM_CONTROLLERS"
    assert (Finance::ModuleCatalog::CONTROLLER_MODULES.values - Finance::ModuleCatalog::IDS).empty?
    refute_includes Finance::ModuleCatalog::CONTROLLER_MODULES.keys, "settings"
  end

  test "every module icon is drawn by the website helper" do
    helper = Object.new.extend(FinanceHelper, ActionView::Helpers::TagHelper)
    fallback = helper.finance_icon("__unknown__")
    Finance::ModuleCatalog::MODULES.each { |definition| refute_equal fallback, helper.finance_icon(definition.icon), definition.icon }
  end

  test "sidebar choices: an explicit choice wins, coming soon is refused, revision grows, usability never changes" do
    user = create(:onboarded_user, usage_region: "US")
    Finance::ModulePreference.set!(user: user, module_key: "budgets", sidebar_visible: true)
    record = Finance::ModulePreference.set!(user: user, module_key: "budgets", sidebar_visible: false)
    assert_equal [false, 2], [record.sidebar_visible, record.revision]
    assert_equal ["budgets"], Finance::ModulePreference.where(user: user).pluck(:module_key)
    assert_raises(ActiveRecord::RecordInvalid) { Finance::ModulePreference.set!(user: user, module_key: "goals", sidebar_visible: true) }
    assert_raises(ActiveRecord::RecordInvalid) { Finance::ModulePreference.set!(user: user, module_key: "settings", sidebar_visible: false) }
    assert_raises(ActiveRecord::StatementInvalid) do
      Finance::ModulePreference.transaction(requires_new: true) { Finance::ModulePreference.insert_all!([{user_id: user.id, module_key: "BAD KEY", enabled: true, changed_at: Time.current, revision: 1}]) }
    end
    choices = Finance::ModuleCatalog.choices_for(user)
    refute Finance::ModuleCatalog.sidebar_visible?("budgets", choices)
    refute Finance::ModuleCatalog.sidebar_visible?("transactions", choices)
    assert Finance::ModuleCatalog.enabled?("budgets"), "hidden from the sidebar, still usable"
    assert_includes Finance::ModuleCatalog.hidden_modules(choices).map(&:id), "budgets"
  end

  test "rows written before the rename keep their meaning (the column is still `enabled`)" do
    user = create(:onboarded_user, usage_region: "US")
    Finance::ModulePreference.insert_all!([{user_id: user.id, module_key: "reports", enabled: true, changed_at: Time.current, revision: 3, created_at: Time.current, updated_at: Time.current},
      {user_id: user.id, module_key: "ai_assistant", enabled: false, changed_at: Time.current, revision: 1, created_at: Time.current, updated_at: Time.current}])
    choices = Finance::ModuleCatalog.choices_for(user)
    assert_equal %w[overview reports], Finance::ModuleCatalog.sidebar_modules(choices).map(&:id)
    assert_equal 3, choices.dig("reports", "revision")
    assert Finance::ModuleCatalog.enabled?("ai_assistant"), "a hidden module still works"
  end

  test "preferences are per person and go away with the account, not with 'delete my financial data'" do
    user = create(:onboarded_user, usage_region: "US")
    other = create(:onboarded_user, usage_region: "US")
    Finance::ModulePreference.set!(user: user, module_key: "reports", sidebar_visible: true)
    refute Finance::ModuleCatalog.sidebar_visible?("reports", Finance::ModuleCatalog.choices_for(other))
    Finance::DataDeletion.call(user: user)
    assert Finance::ModulePreference.where(user: user).exists?
    user.destroy!
    refute Finance::ModulePreference.where(user_id: user.id).exists?
  end
end
