require "test_helper"

# Settings › Feature Library and the sidebar on the website. Every available module works for every
# account; the Feature Library only chooses what the sidebar shows. Synthetic data only.
class FinanceFeatureLibraryTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  CSV_TEXT = "Date,Description,Amount\n2026-01-03,SYNTHETIC GROCER,-42.10\n2026-01-09,ACME PAYROLL,2500.00\n"

  setup do
    # This page's form contract is the one without device sync, whatever the caller's environment says.
    @prior_flag = ENV["BILLIE_MODULE_SYNC"]
    ENV["BILLIE_MODULE_SYNC"] = "0"
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    sign_in @user
  end

  teardown { ENV["BILLIE_MODULE_SYNC"] = @prior_flag }

  def sidebar_labels
    css_select("#module-nav a.bw-nav-link .bw-nav-text").map { |node| node.text.strip }
  end

  def toggle(id, visible, **options)
    patch finance_feature_library_module_path(id), params: {sidebar_visible: visible ? "1" : "0"}.merge(options[:params] || {}), as: options[:as]
  end

  def import_sample
    stream = StringIO.new(CSV_TEXT)
    stream.define_singleton_method(:original_filename) { "synthetic.csv" }
    Finance::StatementImporter.new(user: @user, file: stream, currency: "USD").call
  end

  # Row counts and a digest of every finance table this person owns.
  def finance_fingerprint
    Finance::DataDeletion::MODELS.to_h do |model|
      rows = model.where(user_id: @user.id).map { |row| row.attributes.to_json }.sort
      [model.table_name, [rows.length, Digest::SHA256.hexdigest(rows.join("\n"))]]
    end
  end

  test "a new person sees the two default entries and Settings, in order, in both modes" do
    get finance_dashboard_path
    assert_response :success
    assert_equal ["Financial Overview", "AI Insight", "Settings"], sidebar_labels
    assert_select "#module-nav a[href=?]", finance_dashboard_path, count: 1
    assert_select "#transactions-tabs", count: 0
    assert_select "h1", text: "Financial Overview"

    patch finance_mode_path, params: {mode: "manual"}
    get finance_transactions_path
    assert_response :success
    assert_select "#manual-mode-badge"
    assert_equal ["Financial Overview", "AI Insight", "Settings"], sidebar_labels, "the mode does not change the module list"
    assert_select "#transactions-tabs .bw-tab.is-active", text: "All Transactions"
  end

  test "an existing person with data gets the same new default sidebar and keeps every record" do
    import_sample
    Finance::Budget.create!(user: @user, period: "month", amount: "100.00")
    before = finance_fingerprint
    get finance_dashboard_path
    assert_equal ["Financial Overview", "AI Insight", "Settings"], sidebar_labels
    get finance_transactions_path
    assert_select "body", /SYNTHETIC GROCER/
    assert_equal before, finance_fingerprint
  end

  test "a new person can use every built module without changing anything" do
    {finance_accounts_path => "accounts", finance_categories_path => "categories", finance_budgets_path => "budgets",
     finance_ledger_report_path => "reports", finance_report_path => "reports", finance_recurring_rules_path => "recurring",
     finance_forecast_path => "forecast", finance_insights_path => "ai_assistant"}.each do |path, id|
      get path
      assert_module_page(id)
    end
    assert_equal ["Financial Overview", "AI Insight", "Settings"], sidebar_labels, "visiting pages does not change the sidebar"
    assert_empty Finance::ModulePreference.where(user: @user), "nothing had to be switched on"
  end

  test "showing a module adds it to the sidebar; hiding removes it; data is untouched either way" do
    import_sample
    Finance::Budget.create!(user: @user, period: "month", amount: "123.00")
    Finance::Book.default_for(@user) # the Budgets page creates the default book on first visit
    Finance::AccountCategory.restore_defaults!(@user) # Establish the built-in categories before comparing user records.
    before = finance_fingerprint

    toggle("budgets", true)
    assert_equal before, finance_fingerprint, "turning on changes no financial record"
    assert_redirected_to finance_feature_library_path
    follow_redirect!
    assert_equal ["Financial Overview", "AI Insight", "Budget", "Settings"], sidebar_labels
    get finance_budgets_path
    assert_response :success
    assert_select "#module-disabled", count: 0
    assert_select "body", /123/

    toggle("budgets", false)
    get finance_dashboard_path
    assert_equal ["Financial Overview", "AI Insight", "Settings"], sidebar_labels
    assert_equal before, finance_fingerprint, "a sidebar choice never changes financial records"

    get finance_budgets_path
    assert_module_page("budgets")
    assert_select "body", /123/, "a hidden module still shows its data"
  end

  test "the switch answers JSON with the new sidebar, without a reload" do
    toggle("reports", true, as: :json)
    assert_response :success
    body = response.parsed_body
    assert_equal({"module" => "reports", "sidebar_visible" => true}, body.slice("module", "sidebar_visible"))
    refute body.key?("enabled"), "the answer is about the sidebar, not about turning Reports on"
    assert_includes body["nav"], "id=\"module-nav\""
    assert_includes body["nav"], "Reports"
    assert_match(/Reports now appears in your sidebar/, body["message"])
  end

  test "the form name used before the rename (enabled) is still understood as the sidebar choice" do
    patch finance_feature_library_module_path("budgets"), params: {enabled: "1"}
    assert Finance::ModuleCatalog.sidebar_visible?("budgets", Finance::ModuleCatalog.choices_for(@user))
    patch finance_feature_library_module_path("budgets"), params: {}, as: :json
    assert_response :unprocessable_entity
  end

  test "coming-soon modules cannot be added to the sidebar and have no page; unknown modules are refused" do
    %w[goals household ledgers multi_currency].each do |id|
      toggle(id, true, as: :json)
      assert_response :unprocessable_entity
      assert_equal "not_available", response.parsed_body["error"]
    end
    toggle("crypto", true, as: :json)
    assert_response :not_found
    patch "/app/settings/features/settings", params: {enabled: "0"}, as: :json
    assert_response :not_found, "Settings is not a module"
    assert_empty Finance::ModulePreference.where(user: @user)
    get finance_feature_library_path
    assert_select "#settings-feature-library", {text: /Not implemented|Coming soon|Not available yet|Under development/, count: 0}, "no placeholder labels in Feature Management"
  end

  test "Fixed Assets is a working module: Open link, a sidebar switch, and its place after Accounts & Assets" do
    get finance_feature_library_path
    assert_select "#module-fixed_assets a[href=?]", finance_fixed_assets_path
    assert_select "#module-fixed_assets [role=switch][aria-checked=false]"
    assert_select "#module-fixed_assets .bw-library-desc", text: /Property, vehicles/
    toggle("fixed_assets", true)
    get finance_settings_path
    assert_equal ["Financial Overview", "AI Insight", "Fixed Assets", "Settings"], sidebar_labels
    assert_select "#module-nav a[href=?]", finance_fixed_assets_path
    toggle("fixed_assets", false)
    get finance_fixed_assets_path
    assert_response :success, "a hidden module still opens"
    assert_not_includes sidebar_labels, "Fixed Assets"
  end

  test "all modules can be hidden from the sidebar and still work; Settings always stays" do
    %w[transactions ai_assistant overview categories accounts].each { |id| toggle(id, false) }
    get finance_settings_path
    assert_response :success
    assert_equal ["Settings"], sidebar_labels
    get finance_feature_library_path
    assert_response :success
    get finance_dashboard_path
    assert_module_page("transactions")
    get finance_insights_path
    assert_module_page("ai_assistant")
  end

  test "a module that is not in the sidebar opens directly from Settings and from the Feature Library" do
    get finance_settings_path
    assert_select "#settings-feature-library #module-budgets[data-sidebar=false] a[href=?]", finance_budgets_path
    get finance_feature_library_path
    assert_select "#module-budgets[data-sidebar=false] a[href=?]", finance_budgets_path
    get finance_budgets_path
    assert_module_page("budgets")
  end

  test "writes to a module that is not in the sidebar work" do
    Finance::Book.default_for(@user)
    assert_difference -> { Finance::Budget.where(user_id: @user.id).count }, 1 do
      post finance_budgets_path, params: {budget: {period: "month", amount: "50"}}
    end
    refute Finance::ModuleCatalog.sidebar_visible?("budgets", Finance::ModuleCatalog.choices_for(@user))
  end

  test "return_to only goes to this app's own pages" do
    ["https://evil.example/app", "//evil.example/app", "/app//evil", "/users/sign_out", "javascript:alert(1)"].each do |target|
      patch finance_feature_library_module_path("reports"), params: {sidebar_visible: "1", return_to: target}
      assert_redirected_to finance_feature_library_path
    end
  end

  test "hidden pages stay protected by sign-in and by ownership" do
    other = create(:onboarded_user, usage_region: "US")
    account = Finance::BankAccount.create!(user: other, manual: true, name: "Not mine", account_type: "cash", currency: "USD")
    get edit_finance_account_path(account)
    assert_response :not_found
    sign_out @user
    get finance_feature_library_path
    assert_redirected_to new_user_session_path
  end

  test "recurring entries still post while Recurring & Bills is not in the sidebar" do
    cash = Finance::BankAccount.create!(user: @user, manual: true, name: "Synthetic cash", account_type: "cash", currency: "USD")
    Finance::RecurringRule.create!(user: @user, name: "Synthetic rent", frequency: "monthly", interval: 1, start_on: Date.current << 1, auto_post: true,
      template: {"kind" => "expense", "amount" => "10.00", "account_id" => cash.id, "category" => "Housing"})
    refute Finance::ModuleCatalog.sidebar_visible?("recurring", Finance::ModuleCatalog.choices_for(@user))
    assert Finance::ModuleCatalog.enabled?("recurring")
    get finance_transactions_path
    assert_response :success
    assert Finance::Transaction.where(user_id: @user.id, entry_origin: "recurring").exists?, "hiding a module never stops processing"
  end

  test "the Financial Inbox resumes this user’s pending reviews" do
    receipt = @user.finance_receipts.create!(filename: "review.jpg", source: "upload", status: "needs_review")
    @user.finance_receipts.create!(filename: "dismissed.jpg", source: "upload", status: "dismissed")
    create(:onboarded_user).finance_receipts.create!(filename: "another-person.jpg", source: "upload", status: "needs_review")
    draft = @user.finance_statement_drafts.create!(filename: "review.pdf", sha256: "a" * 64, currency: "USD", expires_at: 20.minutes.from_now,
      rows: [{"description" => "Synthetic", "booked_on" => "2026-11-01", "amount" => "-1"}])
    get finance_add_sync_path
    assert_select "#financial-inbox a", count: 2
    assert_select "#financial-inbox a[href=?]", finance_receipt_path(receipt), text: "review.jpg"
    assert_select "#financial-inbox a[href=?]", finance_statement_draft_path(draft), text: "review.pdf"
  end

  test "Add & Sync lists the four capabilities and marks bank connections as coming soon" do
    get finance_add_sync_path
    assert_response :success
    assert_select "#transactions-tabs .bw-tab.is-active", text: "Add & Sync"
    assert_select "#capability-connect .bw-badge-soon", text: "Coming soon"
    assert_select "#capability-connect a, #capability-connect form, #capability-connect button", {count: 0}, "no fake connection flow"
    assert_select "#capability-import a[href='#{finance_statements_path}']"
    assert_select "#add-sync a[href='#{finance_receipts_path}']"
    assert_select "#capability-quick-add a[href='#{new_finance_entry_path}']"
    assert_select "#capability-quick-add form[action=?]", preview_quick_finance_entries_path
    get finance_statements_path
    assert_select "#transactions-tabs .bw-tab.is-active", text: "Add & Sync"
    assert_select "#transactions-tabs .bw-subtab.is-active", text: "Statements"
  end

  test "the Feature Library is the Features & Sidebar tab, with every module and a filter" do
    get finance_settings_path
    assert_select "#settings-tabs a[aria-current=page][data-settings-category=features]"
    assert_select "#settings-feature-library .bw-library-filters a[data-library-filter]", 3
    assert_select "#settings-feature-library .bw-library-filters a[data-library-filter=unavailable]", 0
    get finance_feature_library_path
    assert_select "#settings-tabs a[aria-current=page][data-settings-category=features]"
    assert_select "#settings-feature-library .bw-library-card", count: 18
    assert_select "#settings-feature-library .bw-library-card [role=switch]", count: 18
    assert_select "#settings-feature-library .bw-library-card .bw-library-desc", count: 18
    assert_select "#module-transactions [role=switch][aria-checked=false]"
    assert_select "#module-budgets [role=switch][aria-checked=false]"
    get finance_feature_library_path(filter: "unavailable")
    assert_select "#settings-feature-library .bw-library-card:not([hidden])", count: 0
    get finance_feature_library_path(filter: "sidebar")
    assert_select "#settings-feature-library .bw-library-card:not([hidden])", count: 2
    get finance_feature_library_path(filter: "hidden")
    assert_select "#settings-feature-library .bw-library-card:not([hidden])", {count: 16}, "all available modules outside the default sidebar"
  end

  test "categories follow the saved order everywhere after a cross-category reorder" do
    toggle("transactions", true)
    get finance_settings_path
    assert_equal ["Financial Overview", "AI Insight", "Transactions", "Settings"], sidebar_labels
    patch finance_sidebar_order_path, params: {module_keys: %w[transactions overview ai_assistant], expected_revision: 0}
    get finance_settings_path
    assert_equal ["Transactions", "Financial Overview", "AI Insight", "Settings"], sidebar_labels
    assert_equal %w[financial intelligence], css_select("#module-nav [data-nav-group]").map { |group| group["data-nav-group"] }
    groups = css_select("#settings-feature-library [data-module-group]")
    assert_equal %w[financial intelligence analytics tax add_sync system], groups.map { |group| group["data-module-group"] }
    assert_equal [%w[transactions accounts fixed_assets categories budgets recurring], %w[overview ai_assistant],
      %w[reports forecast], %w[tax_overview tax_profile tax_planning tax_preparation tax_advisor tax_filing], %w[financial_data_hub], %w[data_management]], groups.map { |group| group.css("[data-module]").map { |row| row["data-module"] } }
    assert_select "#module-fixed_assets a[href=?]", finance_fixed_assets_path
  end

  test "the sidebar shows category headings above their entries; empty categories are left out" do
    toggle("reports", true)
    get finance_dashboard_path
    groups = css_select("#module-nav [data-nav-group]")
    assert_equal %w[intelligence analytics], groups.map { |group| group["data-nav-group"] }
    assert_equal ["Overview & Intelligence", "Analysis & Forecast"], css_select("#module-nav .bw-nav-group-title").map { |title| title.text.strip }
    assert_equal [["Financial Overview", "AI Insight"], ["Reports"]], groups.map { |group| group.css("a.bw-nav-link").map { |link| link.text.strip } }
    groups.each { |group| assert_equal "nav-group-#{group["data-nav-group"]}", group["aria-labelledby"] }
    # Settings stays outside the categories, fixed at the bottom.
    assert_select "#module-nav .bw-nav-group a[href=?]", finance_settings_path, count: 0
    assert_select "#module-nav .bw-system-nav a[href=?]", finance_settings_path, count: 1
    # Flat is a device setting: the same entries in the same order, headings hidden by CSS before first paint.
    get finance_settings_category_path("appearance")
    assert_select "#settings-sidebar-layout input[name=sidebar_layout][value=grouped][checked]"
    assert_select "#settings-sidebar-layout input[name=sidebar_layout][value=flat]"
    assert_select "#settings-sidebar-layout .bw-layout-preview", count: 2
    assert_includes File.read(Rails.root.join("public/billie-theme.js")), %(setAttribute("data-sidebar-layout", "flat"))
    assert_includes File.read(Rails.root.join("public/billie.css")), %(html[data-sidebar-layout="flat"] .bw-nav-group-title { display: none; })
  end

  test "Tax is its own category for every region: Tax Preparation & Review opens at the same address and can be shown" do
    %w[US GB JP BR].each do |region|
      @user.update!(usage_region: region)
      get finance_feature_library_path
      assert_select "[data-module-group=tax] #module-tax_preparation [role=switch][aria-checked=false]", {count: 1}, region
    end
    get finance_tax_preparation_path
    assert_response :success
    assert_select "#module-nav a.is-active", count: 0
    toggle("tax_preparation", true)
    get finance_tax_preparation_path
    assert_select "#module-nav [data-nav-group=tax] a.is-active", text: "Tax Preparation"
    assert_select "#module-nav [data-nav-group=intelligence] a.is-active", count: 0
  end

  test "a category checkbox shows or hides every feature of the category; partly shown categories are mixed" do
    import_sample
    Finance::AccountCategory.restore_defaults!(@user) # Establish the built-in categories before comparing user records.
    before = finance_fingerprint
    get finance_feature_library_path
    assert_select "form[data-category-toggle=intelligence] [role=checkbox][aria-checked=true]"
    assert_select "form[data-category-toggle=financial] [role=checkbox][aria-checked=false]"
    toggle("budgets", true)
    get finance_feature_library_path
    assert_select "form[data-category-toggle=financial] [role=checkbox][aria-checked=mixed]"
    patch finance_feature_library_module_path("financial"), params: {scope: "category", sidebar_visible: "1"}, as: :json
    assert_response :success
    body = response.parsed_body
    assert_includes body["library"], "data-feature-library"
    assert_includes body["nav"], "Fixed Assets"
    get finance_dashboard_path
    assert_equal ["Financial Overview", "AI Insight", "Transactions", "Accounts & Assets", "Fixed Assets", "Categories", "Budget", "Recurring & Bills", "Settings"], sidebar_labels
    patch finance_feature_library_module_path("intelligence"), params: {scope: "category", sidebar_visible: "0"}
    assert_redirected_to finance_feature_library_path
    get finance_dashboard_path
    assert_equal ["Transactions", "Accounts & Assets", "Fixed Assets", "Categories", "Budget", "Recurring & Bills", "Settings"], sidebar_labels
    assert_equal before, finance_fingerprint, "a category switch never changes financial records"
    patch finance_feature_library_module_path("nope"), params: {scope: "category", sidebar_visible: "1"}, as: :json
    assert_response :not_found
  end

  test "restoring the default order keeps the selection; restoring the default features keeps the order" do
    toggle("reports", true)
    patch finance_sidebar_order_path, params: {move_category: "analytics", direction: "up", expected_revision: 0}
    patch finance_sidebar_order_path, params: {move_category: "analytics", direction: "up", expected_revision: 1}
    get finance_dashboard_path
    assert_equal ["Reports", "Financial Overview", "AI Insight", "Settings"], sidebar_labels
    post finance_reset_feature_library_path, params: {settings: "sidebar", scope: "selection"}
    get finance_dashboard_path
    assert_equal ["Financial Overview", "AI Insight", "Settings"], sidebar_labels
    assert Finance::SidebarOrder.keys_for(@user).first(2) == %w[reports forecast], "the order is kept"
    toggle("reports", true)
    post finance_reset_feature_library_path, params: {settings: "sidebar", scope: "structure"}
    get finance_dashboard_path
    assert_equal ["Financial Overview", "AI Insight", "Reports", "Settings"], sidebar_labels
    assert_equal [], Finance::SidebarOrder.keys_for(@user)
  end

  test "Settings renders switches, locked Settings, preview, and the Web data manager" do
    get finance_settings_path(locale: "zh-CN")
    assert_select "#settings-feature-library h2", text: "功能管理"
    assert_select "[data-sidebar-preview] li:not(.bw-preview-group-title)", count: 3
    assert_select "[data-sidebar-preview] li.bw-preview-group-title", count: 1
    assert_select "#module-data_management [role=switch][aria-checked=false]"
    assert_select ".bw-feature-locked", /始终显示/
    patch finance_feature_library_module_path("data_management"), params: {sidebar_visible: "1", settings: "1"}, as: :json
    assert_includes response.parsed_body.fetch("preview"), "数据管理"
    get finance_data_management_path
    assert_response :success
    assert_select "#module-nav a[aria-current=page][href=?]", finance_data_management_path
    assert_select "#settings-database"
    post finance_reset_feature_library_path, params: {settings: "1"}
    assert_redirected_to finance_settings_category_path("features", anchor: "settings-feature-library")
  end

  test "Settings has seven tabs from the registry, one page each, and every section on exactly one tab" do
    seen = []
    Finance::SettingsRegistry::CATEGORIES.each do |category|
      get finance_settings_category_path(category.id)
      assert_response :success
      assert_equal Finance::SettingsRegistry::CATEGORIES.map(&:id), css_select("#settings-tabs a.bw-tab").map { |tab| tab["data-settings-category"] }
      assert_select "#settings-tabs a[aria-current=page]", 1
      assert_select "#settings-tabs a[aria-current=page][data-settings-category=?]", category.id
      assert_select "#settings-panel[data-settings-category=?]", category.id
      Finance::SettingsSections.visible(category.id).each do |section|
        assert_select "##{section.anchor}", {count: 1}, "#{section.id} has its panel on #{category.id}"
        seen << section.id
      end
      assert_select "#settings-index", 0
    end
    assert_equal Finance::SettingsSections.visible.map(&:id).sort, seen.sort
    assert_includes seen, "database"
    get finance_settings_category_path("language")
    assert_select "#settings-language [data-interface-language]"
    assert_select "#settings-ai-language select#ai-response-locale"
    # The interface language belongs to the account, so the apps follow a change made here.
    get finance_settings_category_path("language", locale: "ja")
    assert_equal "ja", @user.reload.locale
    get finance_dashboard_path
    assert_equal "ja", css_select("html").first["lang"]
    get finance_settings_category_path("language", locale: "en")
    get finance_settings_category_path("appearance")
    assert_select "#settings-language", 0
  end

  test "Settings removes only the signed-in user's remembered classification rule" do
    mine = Finance::MerchantRule.create!(user: @user, merchant_key: "synthetic grocery", income: false, category: "Food & dining")
    foreign = Finance::MerchantRule.create!(user: create(:onboarded_user), merchant_key: "private merchant", income: false, category: "Food & dining")
    get finance_settings_category_path("transactions")
    assert_select "#settings-rules", /synthetic grocery/
    assert_select "#settings-rules", {text: /private merchant/, count: 0}
    version = mine.cache_key_with_version
    patch update_rule_finance_settings_path(rule_id: foreign.id), params: {category: "Shopping", version: version}
    assert_response :not_found
    patch update_rule_finance_settings_path(rule_id: mine.id), params: {category: "Shopping", version: version}
    assert_equal "Shopping", mine.reload.category
    patch update_rule_finance_settings_path(rule_id: mine.id), params: {category: "Food & dining", version: version}
    assert_equal "Shopping", mine.reload.category
    delete remove_rule_finance_settings_path(rule_id: foreign.id)
    assert_response :not_found
    assert Finance::MerchantRule.exists?(foreign.id)
    delete remove_rule_finance_settings_path(rule_id: mine.id)
    assert_redirected_to finance_settings_category_path("transactions", anchor: "settings-rules")
    refute Finance::MerchantRule.exists?(mine.id)
  end

  test "sidebar choices saved before the rename are kept" do
    Finance::ModulePreference.insert_all!([{user_id: @user.id, module_key: "reports", enabled: true, changed_at: Time.current, revision: 1, created_at: Time.current, updated_at: Time.current}])
    get finance_dashboard_path
    assert_equal ["Financial Overview", "AI Insight", "Reports", "Settings"], sidebar_labels
  end

  test "preferences persist across sessions" do
    toggle("forecast", true)
    sign_out @user
    sign_in @user
    get finance_dashboard_path
    assert_equal ["Financial Overview", "AI Insight", "Cash Flow Forecast", "Settings"], sidebar_labels
  end

  test "no dead ends: pages that had their own sidebar link are reachable from their module's tabs" do
    # Tax Preparation & Review is its own module (Tax category), no longer a tab of AI Insight.
    get finance_insights_path
    assert_select "#module-tabs a[href='#{finance_tax_preparation_path}']", count: 0
    get finance_tax_preparation_path
    assert_response :success
    assert_select "#module-nav a.is-active", count: 0
    get finance_ledger_report_path
    assert_select "#module-tabs a[href='#{finance_report_path}']"
    get finance_categories_path
    assert_select "#module-tabs a[href='#{finance_dimension_index_path("merchants")}']"
    get finance_transactions_path
    assert_select "#transactions-tabs a[href='#{finance_activity_path}']"
    get finance_add_sync_path
    %w[statements receipts reconciliation].each { |page| assert_select "#transactions-tabs a[href='/app/#{page}']" }
  end

  test "Settings has a Sidebar customization section with the entries in order, Settings fixed last" do
    get finance_settings_path
    assert_response :success
    assert_select "#settings-tabs a[aria-current=page][data-settings-category=features]"
    categories = css_select("#settings-sidebar [data-category-order] > li").map { |li| li["data-category-key"] }
    assert_equal %w[intelligence financial analytics tax add_sync system], categories
    ids = css_select("#settings-sidebar [data-category-order] li[data-module-key]").map { |li| li["data-module-key"] }
    assert_equal Finance::ModuleCatalog.arranged_modules([]).select(&:available?).map(&:id), ids
    assert_equal %w[true true] + ["false"] * 16, css_select("#settings-sidebar li[data-module-key]").map { |li| li["data-sidebar"] }
    assert_select "#settings-sidebar [data-fixed-key='settings'] form", count: 0
    assert_select "#settings-sidebar [data-fixed-key='settings'][draggable]", count: 0
    assert_select "#settings-sidebar [data-category-order] [data-fixed-key]", count: 0
    assert_select "#settings-feature-library #module-budgets [role=switch]"
    # Two Restore buttons on the page, both in this section: default order and default features.
    assert_select "form[action='#{finance_reset_feature_library_path}']", count: 2
    assert_select "#settings-sidebar form[action='#{finance_reset_feature_library_path}'] input[name=scope]", count: 2
  end

  test "the arrow buttons move an entry without JavaScript and the sidebar follows" do
    patch finance_sidebar_order_path, params: {move: "ai_assistant", direction: "up", expected_revision: 0}
    assert_redirected_to finance_settings_category_path("features", anchor: "settings-sidebar")
    follow_redirect!
    assert_equal ["AI Insight", "Financial Overview", "Settings"], sidebar_labels
    assert_equal %w[ai_assistant overview], Finance::SidebarOrder.keys_for(@user).first(2)
    assert_equal 18, Finance::SidebarOrder.keys_for(@user).length, "the full order, category by category"
    # A feature moves only inside its category: Transactions is first in Financial Management.
    patch finance_sidebar_order_path, params: {move: "transactions", direction: "up", expected_revision: 1}
    assert_equal %w[ai_assistant overview transactions], Finance::SidebarOrder.keys_for(@user).first(3)
    # A category moves as a block.
    patch finance_sidebar_order_path, params: {move_category: "financial", direction: "up", expected_revision: 2}
    assert_equal %w[transactions accounts fixed_assets categories budgets recurring ai_assistant overview], Finance::SidebarOrder.keys_for(@user).first(8)
    follow_redirect!
    assert_equal ["AI Insight", "Financial Overview", "Settings"], sidebar_labels, "a category without shown entries adds no heading"
  end

  test "a drag saves the whole order as JSON and returns the new sidebar and section" do
    toggle("categories", true)
    patch finance_sidebar_order_path, params: {module_keys: %w[categories overview], expected_revision: 0}, as: :json
    assert_response :success
    body = response.parsed_body
    assert_equal %w[categories overview ai_assistant], body["order"]
    assert_equal 1, body["revision"]
    assert_includes body["nav"], "module-nav"
    assert_includes body["customization"], "data-sidebar-customization"
    # A second drag based on the old revision is a conflict and changes nothing.
    patch finance_sidebar_order_path, params: {module_keys: %w[accounts], expected_revision: 0}, as: :json
    assert_response :conflict
    assert_equal %w[categories overview], Finance::SidebarOrder.keys_for(@user)
  end

  test "an order with a module that is not available on the website, or a duplicate, is refused" do
    [%w[goals], %w[accounts accounts], %w[nope]].each do |keys|
      patch finance_sidebar_order_path, params: {module_keys: keys}, as: :json
      assert_response :unprocessable_entity, keys.inspect
    end
    assert_equal 0, Finance::SidebarOrder.count
  end

  test "a module shown from Sidebar customization lands in its category; restore resets order and choices" do
    toggle("accounts", true)
    Finance::SidebarOrder.set!(user: @user, module_keys: %w[accounts overview])
    patch finance_feature_library_module_path("budgets"), params: {sidebar_visible: "1", settings: "sidebar", expected_revision: 0}
    assert_redirected_to finance_settings_category_path("features", anchor: "settings-sidebar")
    follow_redirect!
    assert_equal ["Accounts & Assets", "Budget", "Financial Overview", "AI Insight", "Settings"], sidebar_labels
    post finance_reset_feature_library_path, params: {settings: "sidebar"}
    assert_redirected_to finance_settings_category_path("features", anchor: "settings-sidebar")
    follow_redirect!
    assert_equal ["Financial Overview", "AI Insight", "Settings"], sidebar_labels
  end

  # Custom categories, renaming, deleting and moving features between categories (2026-12-02).
  def custom_ids = Finance::SidebarOrder.layout_for(@user)["custom"].map { |item| item["id"] }

  def group_headings = css_select("#module-nav .bw-nav-group-title").map { |node| node.text.strip }

  test "create a custom category, move features into it, rename it and delete it; no feature is lost" do
    toggle("budgets", true)
    toggle("recurring", true)
    patch finance_sidebar_order_path, params: {category_action: "create", name: "  Monthly   bills ", settings: "sidebar", expected_revision: 0}
    assert_response :see_other
    assert_match "#settings-sidebar", response.location
    follow_redirect!
    assert_match "Monthly bills category added.", response.body
    id = custom_ids.first
    assert_match(/\Acustom_[a-z]{8}\z/, id)
    # An empty custom category is listed in Sidebar customization (so features can be moved in), not in the sidebar.
    assert_select "#settings-sidebar li[data-category-key='#{id}'][data-custom-category]"
    assert_select "#settings-sidebar li[data-category-key='#{id}'] .bw-category-empty"
    assert_select "#module-nav [data-nav-group='#{id}']", 0

    patch finance_sidebar_order_path, params: {move: "budgets", to_category: id, expected_revision: 1}
    patch finance_sidebar_order_path, params: {move: "recurring", to_category: id, expected_revision: 2}
    get finance_dashboard_path
    assert_equal ["Overview & Intelligence", "Monthly bills"], group_headings
    assert_equal ["Financial Overview", "AI Insight", "Budget", "Recurring & Bills", "Settings"], sidebar_labels

    patch finance_sidebar_order_path, params: {category_action: "rename", category: id, name: "Bills", expected_revision: 3}
    patch finance_sidebar_order_path, params: {category_action: "rename", category: "intelligence", name: "Home base", expected_revision: 4}
    get finance_dashboard_path
    assert_equal ["Home base", "Bills"], group_headings
    # The Feature Library uses the same names, and its category checkbox covers the custom category.
    get finance_settings_category_path("features")
    assert_select "#settings-feature-library [data-module-group='#{id}'] h3", text: "Bills"
    patch finance_feature_library_module_path(id), params: {scope: "category", sidebar_visible: "0"}
    assert_equal false, Finance::ModuleCatalog.sidebar_visible?("budgets", Finance::ModuleCatalog.choices_for(@user))
    toggle("budgets", true)

    # Moving the category up pins the order; deleting returns its features to Financial Management.
    6.times { patch finance_sidebar_order_path, params: {move_category: id, direction: "up"} }
    get finance_dashboard_path
    assert_equal ["Bills", "Home base"], group_headings
    patch finance_sidebar_order_path, params: {category_action: "delete", category: id, settings: "sidebar"}
    follow_redirect!
    assert_match "Bills category deleted.", response.body
    get finance_dashboard_path
    assert_equal ["Home base", "Financial Management"], group_headings
    assert_equal ["Financial Overview", "AI Insight", "Budget", "Settings"], sidebar_labels
    assert_equal [], custom_ids
    # An empty name restores the translated label; restoring the default categories clears everything.
    patch finance_sidebar_order_path, params: {category_action: "rename", category: "intelligence", name: ""}
    get finance_dashboard_path
    assert_equal ["Overview & Intelligence", "Financial Management"], group_headings
  end

  test "category changes are validated: names, the custom limit, catalog categories cannot be deleted, stale forms conflict" do
    patch finance_sidebar_order_path, params: {category_action: "create", name: "   ", settings: "sidebar"}
    assert_response :see_other
    assert_match "#settings-sidebar", response.location
    assert_equal "Enter a category name of 1 to 40 characters. You can have up to 12 custom categories.", flash[:alert]
    patch finance_sidebar_order_path, params: {category_action: "create", name: "x" * 41}
    patch finance_sidebar_order_path, params: {category_action: "delete", category: "financial"}
    patch finance_sidebar_order_path, params: {category_action: "explode"}
    assert_equal 0, Finance::SidebarOrder.count

    12.times { |n| patch finance_sidebar_order_path, params: {category_action: "create", name: "C#{n}"} }
    assert_equal 12, custom_ids.length
    patch finance_sidebar_order_path, params: {category_action: "create", name: "One more"}
    assert_equal 12, custom_ids.length
    get finance_settings_category_path("features")
    assert_select "#new-category-name[disabled]"

    patch finance_sidebar_order_path, params: {move: "budgets", to_category: "custom_notthere"}
    assert_equal({}, Finance::SidebarOrder.layout_for(@user)["assign"])
    revision = Finance::SidebarOrder.revision_for(@user)
    patch finance_sidebar_order_path, params: {category_action: "rename", category: custom_ids.first, name: "Late", expected_revision: revision - 1}, as: :json
    assert_response :conflict
  end

  test "a drag of categories saves the pinned category order; restoring the default categories removes custom ones" do
    patch finance_sidebar_order_path, params: {category_action: "create", name: "Travel"}
    id = custom_ids.first
    shown = %w[intelligence financial analytics tax add_sync system]
    patch finance_sidebar_order_path, params: {module_keys: Finance::ModuleCatalog.arranged_modules([]).map(&:id), category_order: [id] + shown, expected_revision: 1}, as: :json
    assert_response :success
    assert_equal [id] + shown, Finance::SidebarOrder.layout_for(@user)["order"]
    patch finance_sidebar_order_path, params: {move: "overview", to_category: id, expected_revision: 2}
    get finance_dashboard_path
    assert_equal ["Travel", "Overview & Intelligence"], group_headings
    post finance_reset_feature_library_path, params: {settings: "sidebar", scope: "structure"}
    assert_equal Finance::ModuleCatalog.empty_layout, Finance::SidebarOrder.layout_for(@user)
    get finance_dashboard_path
    assert_equal ["Overview & Intelligence"], group_headings
    assert_equal ["Financial Overview", "AI Insight", "Settings"], sidebar_labels
  end
end
