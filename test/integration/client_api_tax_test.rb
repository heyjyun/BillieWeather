require "test_helper"

# The apps' Tax API (ClientApi::V1::TaxController): the versioned snapshot the native Tax pages render and cache,
# and the same validated writes as the website, with optimistic revisions and tenant isolation.
class ClientApiTaxTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"

  setup do
    @user = create(:onboarded_user, email: "tax-app@example.com", password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    @other = create(:onboarded_user, email: "tax-other@example.com", usage_region: "US")
    @year = @user.finance_today.year
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    @auth = {"Authorization" => "Bearer #{response.parsed_body["token"]}"}
  end

  def transaction(user, description, amount, category, kind: amount.positive? ? "income" : "expense", on: Date.new(@year, 1, 15))
    statement = Finance::Statement.find_or_create_by!(user: user, filename: "tax.csv") { |row| row.assign_attributes(currency: "USD", sha256: SecureRandom.hex(32), transaction_count: 1) }
    Finance::Transaction.create!(user: user, statement: statement, booked_on: on, description: description, amount: amount, category: category, kind: kind)
  end

  def snapshot(**params)
    get "/api/client/v1/tax", params: params, headers: @auth
    assert_response :success
    response.parsed_body
  end

  def patch_facts(body) = patch("/api/client/v1/tax/facts", params: body, headers: @auth, as: :json)

  def confirm_us_profile(revision)
    patch_facts(revision: revision, year: @year, confirmed: true,
      facts: {"residency.country" => "US", "filing.status" => "single", "income.employment" => "true", "income.employment.annual_amount" => "60000", "income.self_employment" => "false"})
    assert_response :success
    response.parsed_body
  end

  test "requires a bearer token on every endpoint" do
    get "/api/client/v1/tax", as: :json
    assert_response :unauthorized
    patch "/api/client/v1/tax/facts", params: {revision: 0}, as: :json
    assert_response :unauthorized
    patch "/api/client/v1/tax/mappings", params: {revision: 0}, as: :json
    assert_response :unauthorized
    post "/api/client/v1/tax/scenarios", params: {revision: 0}, as: :json
    assert_response :unauthorized
    delete "/api/client/v1/tax/scenarios/tx_x", as: :json
    assert_response :unauthorized
  end

  test "a new account gets a versioned snapshot without anything being written; unknown is never zero" do
    body = snapshot
    assert_equal "tax-snapshot/1", body["schema"]
    assert_equal 0, body["revision"]
    assert_equal @year, body["year"]
    assert_includes body["years"], @year
    assert_equal "tx_primary", body.dig("subject", "id")
    assert_equal "incomplete", body.dig("assessment", "status")
    assert_equal [{"key" => "residency.country", "label" => "Country of tax residence"}], body.dig("assessment", "missing")
    assert_nil body.dig("assessment", "results")
    assert_equal false, body.dig("engine", "calculable")
    assert_nil body.dig("engine", "rule_pack")
    fact = body.dig("profile", "facts").find { |row| row["key"] == "filing.status" }
    assert_equal({"type" => "enum", "consequential" => true, "status" => "unknown", "answered" => false}, fact.slice("type", "consequential", "status", "answered"))
    assert_nil fact["value"]
    assert_equal "Single", fact["options"].first["label"]
    assert_equal "residency.country", body["questions"].first["key"]
    assert body.dig("labels", "disclaimer").present?
    assert body["generated_at"].present?
    %w[ledger review tax_classes scenarios scenario_types opportunities obligations payments documents readiness coverage history].each { |key| assert body.key?(key), key }
    assert_equal 0, Tax::WorkspaceRevision.where(user_id: @user.id).count, "reading never writes"
    refute_match(/ssn|tin\b|social_security_number/i, response.body)
  end

  test "labels follow the requested language" do
    body = snapshot(locale: "zh-CN")
    assert_equal "zh-CN", body["locale"]
    assert_equal I18n.t("billie.tax.facts.filing_status.label", locale: "zh-CN"), body.dig("profile", "facts").find { |row| row["key"] == "filing.status" }["label"]
    assert_equal "en", snapshot(locale: "xx")["locale"]
  end

  test "confirmed facts calculate; the snapshot carries the engine inputs and the same totals as Tax::Assessment" do
    body = confirm_us_profile(0)
    assert_equal 1, body["revision"]
    assert_equal "estimate", body.dig("assessment", "status")
    assert_equal({"id" => "us.federal.individual.#{@year}", "tax_year" => @year, "jurisdiction" => "US"}, body.dig("engine", "rule_pack").slice("id", "tax_year", "jurisdiction")) if Tax::Knowledge.rule_pack_for("US", @year)
    assert_equal({"calculable" => true, "filing_status" => "single", "wages" => "60000.00", "se_net" => "0.00", "aged_or_blind_count" => 0},
      body["engine"].slice("calculable", "filing_status", "wages", "se_net", "aged_or_blind_count"))
    workspace = Tax::WorkspaceStore.new(@user).load
    expected = Tax::Assessment.new(Tax::Profile.new(workspace, tax_year: @year), today: @user.finance_today).call
    assert_equal expected.dig("results", "total_tax"), body.dig("assessment", "results", "total_tax")
    assert body.dig("assessment", "steps").all? { |step| step["label"].present? && step["amount"].present? }
    assert body.dig("assessment", "steps").any? { |step| step["source_url"].to_s.start_with?("https://") }
    fact = body.dig("profile", "facts").find { |row| row["key"] == "filing.status" }
    assert_equal({"value" => "single", "value_label" => "Single", "status" => "confirmed", "source" => "user_input", "source_label" => "Entered by you"},
      fact.slice("value", "value_label", "status", "source", "source_label"))
    assert_equal "residency.country", workspace.facts.find { |row| row["key"] == "residency.country" }["key"]
    assert_nil workspace.facts.find { |row| row["key"] == "residency.country" }["tax_year"], "residency applies to every year, as on the website"
    assert_equal "profile_edited", body["history"].first["action"]
    assert body["coverage"]["calculates"]
  end

  test "consequential facts need an explicit confirmation; invalid values are refused; nothing is half-applied" do
    patch_facts(revision: 0, year: @year, facts: {"filing.status" => "single"})
    assert_response :unprocessable_entity
    assert_equal({"error" => "confirmation_required", "keys" => ["filing.status"]}, response.parsed_body)
    patch_facts(revision: 0, year: @year, facts: {"household.dependents" => "2"})
    assert_response :success, "a non-consequential fact needs no confirmation"
    patch_facts(revision: 1, year: @year, confirmed: true, facts: {"filing.status" => "made_up"})
    assert_response :unprocessable_entity
    assert_equal "invalid", response.parsed_body["error"]
    patch_facts(revision: 1, year: @year, facts: {"no.such.fact" => "1"})
    assert_response :unprocessable_entity
    patch_facts(revision: 1, year: @year, facts: {"household.dependents" => "-3"})
    assert_response :unprocessable_entity
    assert_equal 1, Tax::WorkspaceStore.new(@user).load.revision
    patch_facts(revision: 1, year: @year, unknown: ["prior_year.agi"])
    assert_response :success
    assert_equal "unknown", response.parsed_body.dig("profile", "facts").find { |row| row["key"] == "prior_year.agi" }.values_at("status").first
  end

  test "a stale revision is a conflict and does not overwrite" do
    confirm_us_profile(0)
    patch_facts(revision: 0, year: @year, facts: {"household.dependents" => "3"})
    assert_response :conflict
    assert_equal({"error" => "conflict"}, response.parsed_body)
    patch_facts(year: @year, facts: {"household.dependents" => "3"})
    assert_response :unprocessable_entity, "a write without a revision is refused"
    assert_nil Tax::Profile.new(Tax::WorkspaceStore.new(@user).load, tax_year: @year).value("household.dependents")
  end

  test "transactions needing review are listed and classified with the website's rules; another person's id is 404" do
    confirm_us_profile(0)
    freelance = transaction(@user, "CLIENT INVOICE", 1200, "Side income")
    transaction(@user, "GROCERY", -40, "Groceries")
    foreign = transaction(@other, "OTHER CLIENT", 999, "Side income")
    body = snapshot(year: @year)
    row = body.dig("review", "transactions").find { |item| item["id"] == freelance.id }
    assert_equal({"date" => Date.new(@year, 1, 15).iso8601, "description" => "CLIENT INVOICE", "amount" => "1200.0", "review_status" => "suggested"},
      row.slice("date", "description", "amount", "review_status"))
    assert row["suggested_treatment"].present?
    refute body.dig("review", "transactions").any? { |item| item["id"] == foreign.id }
    refute body.dig("review", "transactions").any? { |item| item["description"] == "GROCERY" }, "personal spending is not tax-relevant"

    patch "/api/client/v1/tax/mappings", params: {revision: body["revision"], year: @year, transaction_ids: [foreign.id], tax_class: "self_employment_income"}, headers: @auth, as: :json
    assert_response :not_found
    patch "/api/client/v1/tax/mappings", params: {revision: body["revision"], year: @year, transaction_ids: [freelance.id, foreign.id], tax_class: "self_employment_income"}, headers: @auth, as: :json
    assert_response :not_found, "a mixed list is refused as a whole"
    patch "/api/client/v1/tax/mappings", params: {revision: body["revision"], year: @year, transaction_ids: [freelance.id], tax_class: "nonsense"}, headers: @auth, as: :json
    assert_response :unprocessable_entity
    assert_empty Tax::WorkspaceStore.new(@user).load.mappings

    patch "/api/client/v1/tax/mappings", params: {revision: body["revision"], year: @year, transaction_ids: [freelance.id], tax_class: "self_employment_income"}, headers: @auth, as: :json
    assert_response :success
    after = response.parsed_body
    refute after.dig("review", "transactions").any? { |item| item["id"] == freelance.id }
    assert_equal "confirmed", Tax::WorkspaceStore.new(@user).load.mappings[freelance.id.to_s]["review_status"]
    assert_equal "1200.00", after.dig("ledger", "totals", "self_employment_income")
    assert_empty Tax::WorkspaceStore.new(@other).load.mappings
  end

  test "scenarios are compared by the deterministic engine and can be removed" do
    body = confirm_us_profile(0)
    post "/api/client/v1/tax/scenarios", params: {revision: body["revision"], year: @year, type: "pretax_deferral", amount: "5000"}, headers: @auth, as: :json
    assert_response :success
    scenario = response.parsed_body["scenarios"].sole
    assert_equal "pretax_deferral", scenario["type"]
    assert_equal "-5000.00", scenario["cash_effect"]
    assert BigDecimal(scenario["tax_delta"]).negative?, "a pre-tax contribution lowers the estimate"
    revision = response.parsed_body["revision"]
    post "/api/client/v1/tax/scenarios", params: {revision: revision, year: @year, type: "unknown_type", amount: "5"}, headers: @auth, as: :json
    assert_response :unprocessable_entity
    post "/api/client/v1/tax/scenarios", params: {revision: revision, year: @year, type: "extra_wages", amount: "-5"}, headers: @auth, as: :json
    assert_response :unprocessable_entity
    delete "/api/client/v1/tax/scenarios/tx_missing", params: {revision: revision, year: @year}, headers: @auth, as: :json
    assert_response :not_found
    delete "/api/client/v1/tax/scenarios/#{scenario["id"]}", params: {revision: revision, year: @year}, headers: @auth, as: :json
    assert_response :success
    assert_empty response.parsed_body["scenarios"]
  end

  test "another person's workspace is never visible" do
    other_store = Tax::WorkspaceStore.new(@other)
    other_store.update(action: "profile_edited") do |workspace|
      Tax::Profile.new(workspace, tax_year: @year).set!("residency.region", "OTHER-REGION-SECRET", source: "user_input")
      workspace.scenarios << {"id" => "tx_otherscenario", "subject_id" => "tx_primary", "tax_year" => @year, "type" => "extra_wages", "amount" => "10.00"}
      nil
    end
    get "/api/client/v1/tax", params: {year: @year}, headers: @auth
    refute_match "OTHER-REGION-SECRET", response.body
    refute_match "tx_otherscenario", response.body
    delete "/api/client/v1/tax/scenarios/tx_otherscenario", params: {revision: 0, year: @year}, headers: @auth, as: :json
    assert_response :not_found
    assert_equal 1, other_store.load.scenarios.length
  end
end
