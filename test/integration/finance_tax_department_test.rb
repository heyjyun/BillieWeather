require "test_helper"

# The Tax Department on the website (docs/architecture/tax-department.md): six pages, every tab renders (with
# missing translations raising in tests), the natural-language flow only proposes, confirmed facts calculate,
# transaction mapping, exports, Tax Advisor / Tax Filing as coming-soon placeholders, independence from AI Insight and isolation.
class FinanceTaxDepartmentTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  PAGES = Finance::TaxWorkspaceContext::TABS

  setup do
    @user = create(:onboarded_user)
    sign_in @user
    @year = Date.current.year
  end

  def path_for(page, **params) = Rails.application.routes.url_helpers.public_send("finance_#{page}_path", **params)

  def workspace = Tax::WorkspaceStore.new(@user).load

  def profile = Tax::Profile.new(workspace, tax_year: @year)

  def transaction(description, amount, category, kind: amount.positive? ? "income" : "expense", on: Date.new(@year, 1, 15))
    @statement ||= Finance::Statement.create!(user: @user, filename: "tax.csv", currency: "USD", sha256: "b" * 64, transaction_count: 1)
    Finance::Transaction.create!(user: @user, statement: @statement, booked_on: on, description: description, amount: amount, category: category, kind: kind)
  end

  test "every Tax page and tab renders for a new account without writing anything" do
    PAGES.each do |page, tabs|
      (tabs.presence || [nil]).each do |tab|
        get path_for(page, tab: tab)
        assert_response :success, "#{page}/#{tab}"
        assert_select "#tax-tabs .bw-tab.is-active", tabs.any? ? 1 : 0
      end
    end
    assert_equal 0, Tax::WorkspaceRevision.where(user_id: @user.id).count, "visiting Tax never writes"
    get finance_tax_overview_path
    assert_select "#tax-ask textarea[name=text]"
    assert_match I18n.t("billie.tax.common.unknown"), response.body, "unknown values are shown as Unknown, not zero"
  end

  test "every Tax page and tab renders in every supported language" do
    (YAML.safe_load_file(Rails.root.join("config/locales/locales.yml"), aliases: true).fetch("locales").keys - ["en"]).each do |locale|
      PAGES.each do |page, tabs|
        (tabs.presence || [nil]).each do |tab|
          get path_for(page, tab: tab, locale: locale)
          assert_response :success, "#{locale} #{page}/#{tab}"
        end
      end
      get finance_tax_overview_path(locale: locale)
      assert_match I18n.t("billie.tax.common.disclaimer", locale: locale), response.body
    end
  end

  test "the original Tax URL keeps working; /app/tax/preparation redirects to it; Tax works without AI Insight in the sidebar" do
    get "/app/tax"
    assert_response :success
    get "/app/tax/preparation?tab=documents"
    assert_redirected_to "/app/tax?tab=documents"
    Finance::ModulePreference.set!(user: @user, module_key: "ai_assistant", sidebar_visible: false)
    get finance_tax_overview_path
    assert_response :success
    get finance_insights_path
    assert_response :success
    assert_no_match "tax-ask", response.body, "AI Insight has no Tax workspace"
  end

  test "natural language proposes facts; confirming them makes the overview calculate" do
    post finance_tax_ask_path, params: {text: "I live in the US, salary $60,000. I'm single and file as single."}
    assert_redirected_to finance_tax_overview_path(anchor: "tax-ask")
    assert_nil profile.value("income.employment"), "nothing is applied before confirmation"
    proposal = workspace.proposals.last
    assert_equal "pending", proposal["status"]
    follow_redirect!
    assert_select "#proposal-#{proposal["id"]}"
    post finance_apply_tax_proposal_path(proposal["id"]), params: {keys: proposal["changes"].map { |c| c["key"] }, return_to: "overview"}
    assert_redirected_to finance_tax_overview_path
    assert profile.true?("income.employment")
    patch finance_tax_profile_facts_path, params: {facts: {"income_self_employment" => "false"}}
    get finance_tax_planning_path
    assert_response :success
    assert_select ".bw-tax-status .bw-badge", text: I18n.t("billie.tax.status.estimate")
    assert_select ".bw-tax-steps li", minimum: 4
  end

  test "manual edits validate values, record provenance and history" do
    patch finance_tax_profile_facts_path, params: {facts: {"household_dependents" => "two"}}
    assert_match I18n.t("billie.tax.errors.invalid"), flash[:alert].to_s
    patch finance_tax_profile_facts_path, params: {facts: {"residency_country" => "CA", "household_dependents" => "2"}}
    assert_equal "CA", profile.value("residency.country")
    assert_equal "user_input", profile.fact("household.dependents").dig("provenance", "source")
    get finance_tax_profile_path(tab: "history")
    assert_select "td", text: I18n.t("billie.tax.actions.profile_edited")
    get finance_tax_overview_path
    assert_select ".bw-tax-status-unsupported", 1, "Canada is a known jurisdiction without a verified calculation"
  end

  test "transaction mapping is separate from categories, counts once, and changed transactions need review" do
    income = transaction("Client invoice", 5000, "Side income")
    expense = transaction("Laptop", -1200, "Software & services")
    patch finance_tax_mappings_path, params: {transaction_ids: [income.id, expense.id]}
    ws = workspace
    assert_equal "self_employment_income", ws.mappings[income.id.to_s]["tax_class"]
    assert_equal "confirmed", ws.mappings[expense.id.to_s]["review_status"]
    assert_equal "Side income", income.reload.category, "the financial category is unchanged"
    summary = Tax::Ledger.new(@user, ws, subject_id: ws.active_subject["id"], tax_year: @year, currency: "USD").summary
    assert_equal BigDecimal("5000"), summary.total("self_employment_income")
    income.update!(amount: 5500)
    summary = Tax::Ledger.new(@user, workspace, subject_id: ws.active_subject["id"], tax_year: @year, currency: "USD").summary
    assert_equal 0, summary.total("self_employment_income"), "a changed transaction is not counted until reviewed"
    assert_equal 1, summary.counts["needs_review"]
    get finance_tax_preparation_path(tab: "income_expenses", filter: "needs_review")
    assert_select "#txn-#{income.id}"
  end

  test "a payment linked to a classified tax payment transaction is counted once" do
    paid = transaction("IRS estimated tax", -800, "Taxes")
    patch finance_tax_mappings_path, params: {transaction_id: paid.id, tax_class: "tax_payment"}
    post finance_tax_payments_path, params: {kind: "estimated", amount: "800", paid_on: paid.booked_on.iso8601, currency: "USD", transaction_id: paid.id}
    ws = workspace
    payments = Tax::Ledger.new(@user, ws, subject_id: ws.active_subject["id"], tax_year: @year, currency: "USD").payments
    assert_equal 1, payments.length
    post finance_tax_payments_path, params: {kind: "estimated", amount: "800", paid_on: paid.booked_on.iso8601, transaction_id: paid.id}
    assert_equal 1, workspace.payments.length, "the same transaction cannot be recorded twice"
  end

  test "workpaper export is labelled unofficial, snapshots the calculation and neutralizes formulas" do
    transaction("=HYPERLINK(\"x\")", 300, "Side income")
    get finance_tax_export_path(format: :json)
    assert_response :success
    package = JSON.parse(response.body)
    assert_match "Not a tax return", package["notice"]
    assert_equal 1, workspace.calculations.length
    get finance_tax_export_path(format: :csv)
    refute_match(/^=HYPERLINK/, response.body)
  end

  test "Tax Advisor and Tax Filing are coming-soon placeholders: no forms, sharing, invitations or filing" do
    %w[tax_advisor tax_filing].each do |page|
      get path_for(page)
      assert_response :success
      feature = page.delete_prefix("tax_")
      assert_select "[data-coming-soon=#{feature}]", 1
      assert_select ".bw-badge-soon", text: I18n.t("billie.tax.coming_soon.badge")
      assert_select "main form", 0, "#{page} has no forms"
      assert_match I18n.t("billie.tax.coming_soon.#{feature}.not_yet"), response.body
    end
    assert_raises(ActionController::RoutingError, NameError) { Rails.application.routes.recognize_path("/app/tax/advisor/grants", method: :post) }
    refute Rails.application.routes.url_helpers.respond_to?(:finance_tax_filing_records_path), "no filing records endpoint"
    assert_equal 0, Tax::WorkspaceRevision.where(user_id: @user.id).count
    Finance::ModulePreference.set!(user: @user, module_key: "tax_filing", sidebar_visible: true)
    get finance_tax_filing_path
    assert_response :success
  end

  test "another account's transactions and Tax workspace are not reachable" do
    other = create(:onboarded_user)
    statement = Finance::Statement.create!(user: other, filename: "o.csv", currency: "USD", sha256: "c" * 64, transaction_count: 1)
    theirs = Finance::Transaction.create!(user: other, statement: statement, booked_on: Date.new(@year, 2, 1), description: "Theirs", amount: 10, category: "Side income", kind: "income")
    Tax::WorkspaceStore.new(other).update(action: "x") { |ws| Tax::Profile.new(ws, tax_year: @year).set!("income.rental", true, source: "user_input") }
    get finance_tax_overview_path # (a first request that 404s would not persist the test sign-in cookie)
    get finance_tax_profile_path
    assert_nil profile.value("income.rental"), "another account's workspace is never loaded"
    patch finance_tax_mappings_path, params: {transaction_id: theirs.id, tax_class: "business_income"}
    assert_response :not_found
    assert_empty workspace.mappings
    get finance_tax_preparation_path(tab: "income_expenses", filter: "all")
    assert_no_match "Theirs", response.body
  end

  test "a stale form is refused instead of overwriting newer changes" do
    patch finance_tax_profile_facts_path, params: {facts: {"income_rental" => "true"}}
    patch finance_tax_profile_facts_path, params: {revision: 0, facts: {"income_rental" => "false"}}
    assert_match I18n.t("billie.tax.errors.conflict"), flash[:alert].to_s
    assert profile.true?("income.rental")
  end
end
