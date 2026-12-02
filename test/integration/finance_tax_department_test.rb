require "test_helper"

# The Tax Department on the website (docs/architecture/tax-department.md): six pages, every tab renders (with
# missing translations raising in tests), the natural-language flow only proposes, confirmed facts calculate,
# transaction mapping, exports, advisor permissions, filing gates, independence from AI Insight and isolation.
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
      tabs.each do |tab|
        get path_for(page, tab: tab)
        assert_response :success, "#{page}/#{tab}"
        assert_select "#tax-tabs .bw-tab.is-active", 1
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
        tabs.each do |tab|
          get path_for(page, tab: tab, locale: locale)
          assert_response :success, "#{locale} #{page}/#{tab}"
        end
      end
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

  test "advisor access needs consent, is scoped, expires, and stops at revocation" do
    post finance_tax_advisors_path, params: {name: "Pat Lee", role: "cpa", email: "pat@example.com"}
    advisor = workspace.advisors.last
    assert_equal "unverified", advisor["verification"]
    post finance_tax_grants_path, params: {advisor_id: advisor["id"], scopes: ["profile"], tax_years: [@year], days: 30}
    assert_empty workspace.grants, "no permission without explicit consent"
    post finance_tax_grants_path, params: {advisor_id: advisor["id"], scopes: ["profile"], tax_years: [@year], days: 30, consent: "1"}
    grant = workspace.grants.last
    get finance_tax_grant_package_path(grant["id"])
    assert_response :success
    package = JSON.parse(response.body)
    assert_equal ["profile"], package["scopes"]
    refute package.key?("transactions"), "only granted scopes are included"
    get finance_tax_grant_package_path(grant["id"], year: @year - 1)
    assert_redirected_to finance_tax_advisor_path(tab: "shared")
    post finance_revoke_tax_grant_path(grant["id"])
    get finance_tax_grant_package_path(grant["id"], year: @year)
    assert_redirected_to finance_tax_advisor_path(tab: "shared")
    travel_to 40.days.from_now do
      assert_equal "expired", Tax::Advisors.state({"expires_at" => grant["expires_at"]})
    end
    actions = Tax::Advisors.audit_trail(workspace).map { |event| event["action"] }
    assert_includes actions, "advisor_package_exported"
    assert_includes actions, "access_revoked"
    get finance_tax_advisor_path
    assert_select "button[disabled]", text: I18n.t("billie.tax.advisor.invite")
  end

  test "filing never simulates submission: native e-file is refused and records are labelled as reported" do
    post finance_tax_filing_records_path, params: {method: "native_efile", status: "filed_reported"}
    assert_empty workspace.filings
    post finance_tax_filing_records_path, params: {method: "tax_software", status: "accepted_reported", reference: "ABC-123456789", filed_on: "#{@year}-04-10"}
    record = workspace.filings.last
    assert_equal "•••6789", record["reference"], "only the last four characters are kept"
    assert_equal "user", record["reported_by"]
    get finance_tax_filing_path(tab: "history")
    assert_match I18n.t("billie.tax.filing.reported_by_you"), response.body
    get finance_tax_filing_path(tab: "preview")
    assert_match I18n.t("billie.tax.filing.watermark"), response.body
  end

  test "another account's transactions and grants are not reachable" do
    other = create(:onboarded_user)
    statement = Finance::Statement.create!(user: other, filename: "o.csv", currency: "USD", sha256: "c" * 64, transaction_count: 1)
    theirs = Finance::Transaction.create!(user: other, statement: statement, booked_on: Date.new(@year, 2, 1), description: "Theirs", amount: 10, category: "Side income", kind: "income")
    Tax::WorkspaceStore.new(other).update(action: "x") { |ws| ws.grants << {"id" => "tx_000000000001", "advisor_id" => "a", "subject_id" => ws.active_subject["id"], "scopes" => ["profile"], "tax_years" => [@year], "expires_at" => 1.day.from_now.utc.iso8601} }
    get finance_tax_overview_path # (a first request that 404s would not persist the test sign-in cookie)
    get finance_tax_grant_package_path("tx_000000000001")
    assert_response :not_found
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
