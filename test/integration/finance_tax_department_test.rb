require "test_helper"

# The Tax Department on the website (docs/architecture/tax-department.md): six pages, every tab renders (with
# missing translations raising in tests), the natural-language flow only proposes, confirmed facts calculate,
# transaction mapping, exports, Tax Filing's readiness/export/filing-record journey, Tax Advisor as a coming-soon
# placeholder, independence from AI Insight and isolation.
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

  test "natural language proposes facts; confirming them (with edits) makes the overview calculate" do
    post finance_tax_ask_path, params: {text: "I live in the US, salary $60,000. I'm married."}, headers: {"Referer" => "http://www.example.com#{finance_tax_overview_path}"}
    proposal = workspace.proposals.last
    assert_redirected_to "#{finance_tax_overview_path}#proposal-#{proposal["id"]}"
    assert_nil profile.value("income.employment"), "nothing is applied before confirmation"
    assert_equal "pending", proposal["status"]
    follow_redirect!
    assert_select "#proposal-#{proposal["id"]} select, #proposal-#{proposal["id"]} input[type=text]", minimum: 1
    items = proposal["changes"].to_h { |c| [c["key"], {selected: "1", value: c["value"].to_s}] }
    items["household.married"] = {selected: "0", value: "true"}
    items["filing.status"] = {selected: "1", value: "single"} if items.key?("filing.status")
    post finance_confirm_tax_assistant_path(proposal["id"]), params: {items: items, revision: workspace.revision}, headers: {"Referer" => "http://www.example.com#{finance_tax_overview_path}"}
    assert_redirected_to finance_tax_overview_path
    assert profile.true?("income.employment")
    assert_nil profile.value("household.married"), "an unticked item is not applied"
    patch finance_tax_profile_facts_path, params: {facts: {"income_self_employment" => "false", "filing_status" => "single"}, confirm: "1"}
    get finance_tax_planning_path
    assert_response :success
    assert_select ".bw-tax-status .bw-badge", text: I18n.t("billie.tax.status.estimate")
    assert_select ".bw-tax-steps li", minimum: 4
  end

  test "Billie panel is on every Tax page; JSON answers never write; proposals are confirmed or dismissed with edits" do
    PAGES.each_key do |page|
      get path_for(page)
      assert_select "[data-tax-billie] textarea[name=text]", 1, page
    end
    post finance_tax_ask_path, params: {text: "What information is still missing?"}, as: :json
    assert_response :success
    body = response.parsed_body
    assert_equal "answer", body["kind"]
    assert_equal "missing", body.dig("answer", "topic")
    assert_equal 0, Tax::WorkspaceRevision.where(user_id: @user.id).count, "an answer never writes"

    post finance_tax_ask_path, params: {text: "What if I buy a $2,000 camera for my business?"}, as: :json
    body = response.parsed_body
    assert_equal "proposal", body["kind"]
    assert_equal "scenario.create", body.dig("proposal", "action")
    id = body.dig("proposal", "id")
    post finance_confirm_tax_assistant_path(id), params: {revision: body["revision"], items: [{ref: "amount", value: "1800", selected: true}]}, as: :json
    assert_response :success
    assert_equal "applied", response.parsed_body["kind"]
    assert_equal "1800.00", workspace.scenarios.last["amount"]

    post finance_tax_ask_path, params: {text: "I rent out an apartment"}, as: :json
    id = response.parsed_body.dig("proposal", "id")
    post finance_dismiss_tax_assistant_path(id), params: {revision: response.parsed_body["revision"]}, as: :json
    assert_equal "dismissed", response.parsed_body["kind"]
    assert_nil profile.value("income.rental")
    post finance_confirm_tax_assistant_path(id), params: {items: []}, as: :json
    assert_response :not_found
    post finance_confirm_tax_assistant_path("tx_000000000000"), params: {revision: 0, items: []}, as: :json
    assert_response :conflict
  end

  test "without script, an answer renders on a page with the disclaimer" do
    post finance_tax_ask_path, params: {text: "When are my estimated payments due?"}
    assert_response :success
    assert_select "[data-tax-billie-result=answer]"
    assert_match I18n.t("billie.tax.common.disclaimer"), response.body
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

  test "Tax Advisor lists honest external directories and the person's own advisor contacts, never a live search or grants" do
    get finance_tax_advisor_path
    assert_response :success
    assert_select "[data-coming-soon]", 0, "tax_advisor is no longer a placeholder"
    assert_match "irs.treasury.gov/rpo", response.body
    assert_match I18n.t("billie.tax.advisor.contacts_empty"), response.body
    assert_equal 0, Tax::WorkspaceRevision.where(user_id: @user.id).count, "visiting never writes"
    assert_raises(ActionController::RoutingError, NameError) { Rails.application.routes.recognize_path("/app/tax/advisor/grants", method: :post) }

    post finance_tax_advisor_contacts_path, params: {name: "Jamie Lin", firm: "Lin Tax LLC", contact_method: "email", contact_value: "jamie@example.com"}
    assert_redirected_to finance_tax_advisor_path
    contact = workspace.advisors.find { |row| row["subject_id"] == workspace.active_subject["id"] }
    assert_equal "Jamie Lin", contact["name"]

    post finance_tax_advisor_contacts_path, params: {name: ""}
    assert_match I18n.t("billie.tax.errors.invalid"), flash[:alert].to_s

    delete finance_tax_advisor_contact_path(contact["id"])
    assert_redirected_to finance_tax_advisor_path
    assert_empty workspace.advisors
  end

  test "Tax Filing is a real readiness -> export -> filing-record journey, never files anything itself" do
    get finance_tax_filing_path
    assert_response :success
    assert_select "[data-coming-soon]", 0, "tax_filing is no longer a placeholder"
    assert_select "form[action=?]", finance_record_tax_filing_path
    assert_match I18n.t("billie.tax.preparation.export_json"), response.body
    assert_equal 0, Tax::WorkspaceRevision.where(user_id: @user.id).count, "visiting never writes"
    assert_raises(ActionController::RoutingError, NameError) { Rails.application.routes.recognize_path("/app/tax/filing/efile", method: :post) }

    post finance_record_tax_filing_path, params: {status: "filed", method: "cpa_or_advisor", filed_on: "2027-03-15", confirmation_number: "abc123"}
    assert_redirected_to finance_tax_filing_path
    filing = Tax::Filing.current(workspace, workspace.active_subject["id"], @year)
    assert_equal "filed", filing["status"]
    assert_equal "cpa_or_advisor", filing["method"]
    assert_equal "abc123", filing["confirmation_number"]

    post finance_record_tax_filing_path, params: {status: "bogus"}
    assert_match I18n.t("billie.tax.errors.invalid"), flash[:alert].to_s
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
