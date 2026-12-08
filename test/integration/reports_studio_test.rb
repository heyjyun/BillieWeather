require "test_helper"
require_relative "../support/billie_method_stub"

# Reports 2.0 Studio feature flag: on in development/test, off in Production until approved.
class ReportsStudioTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar
  include BillieMethodStub

  test "the flag is on in test and development, off in production unless BILLIE_FEATURE_REPORTS_STUDIO=1" do
    assert Finance::Reports::Studio.enabled?
    production = ActiveSupport::EnvironmentInquirer.new("production")
    stub_method(Rails, :env, production) do
      with_env(Finance::Reports::Studio::FLAG => nil) { refute Finance::Reports::Studio.enabled? }
      with_env(Finance::Reports::Studio::FLAG => "0") { refute Finance::Reports::Studio.enabled? }
      with_env(Finance::Reports::Studio::FLAG => "1") { assert Finance::Reports::Studio.enabled? }
    end
  end

  test "while off, every studio route is absent (404) and /app/reports is unaffected" do
    sign_in create(:onboarded_user)
    stub_method(Finance::Reports::Studio, :enabled?, false) do
      get "/app/reports"
      assert_response :success
      %w[/app/reports/facts /app/reports/saved /app/reports/snapshots /app/reports/exports /app/reports/preferences].each do |path|
        get path
        assert_response :not_found, path
      end
      post "/app/reports/resolve", params: {text: "spending"}, as: :json
      assert_response :not_found
      get "/api/client/v1/reports/sync"
      assert_response :not_found
    end
  end

  test "while on, the studio routes exist" do
    stub_method(Finance::Reports::Studio, :enabled?, true) do
      routes = Rails.application.routes.routes.map { |route| [route.defaults[:controller], route.path.spec.to_s] }
      assert_includes routes, ["finance/reports_studio", "/app/reports/facts(.:format)"]
      assert_includes routes, ["finance/reports_ai", "/app/reports/resolve(.:format)"]
      assert_includes routes, ["client_api/v1/reports", "/api/client/v1/reports/sync(.:format)"]
      assert_equal "/app/reports/facts", Rails.application.routes.url_helpers.finance_reports_studio_facts_path
    end
  end

  # --- /app/reports page ---------------------------------------------------------------------------

  test "with the flag on, /app/reports mounts the studio over the server-rendered fallback" do
    sign_in create(:onboarded_user)
    get "/app/reports"
    assert_response :success
    host = css_select("#reports-studio").first
    assert host, "studio host"
    payload = JSON.parse(host["data-page"])
    assert_equal "/app/reports/facts", payload.dig("endpoints", "facts")
    assert_equal "/app/reports/saved/__UUID__", payload.dig("endpoints", "savedItem")
    assert_match(/\A\d{4}-\d{2}-\d{2}\z/, payload["today"])
    assert_kind_of Array, payload["features"]
    assert_select "#reports-studio [data-reports-fallback] #report-metrics"
    assert_select "#reports-studio [data-reports-fallback] #business-accounting"
    # Content-versioned (BilliePublicAssets): the edge caches only ?v=<16 hex of the file's digest>.
    assert_select "script[type=module][src=?]", BilliePublicAssets.path("/reports-studio.js")
    assert_match(/\A\/reports-studio\.js\?v=[0-9a-f]{16}\z/, BilliePublicAssets.path("/reports-studio.js"))
    assert_select "link[rel=stylesheet][href=?]", BilliePublicAssets.path("/reports-studio.css")
    assert_equal "/reports-studio/fonts/", payload.dig("endpoints", "fontBase")
    %w[preferences saved snapshots exports resolve commentary signals].each { |key| assert payload.dig("endpoints", key), key }
    assert_equal "/app/reports/snapshots/__UUID__", payload.dig("endpoints", "snapshot")
  end

  test "the page's features reflect only the signed-in person's workspace" do
    owner = create(:onboarded_user)
    Finance::BankAccount.create!(user: owner, manual: true, name: "Owner checking", account_type: "checking", currency: "USD")
    sign_in owner
    get "/app/reports"
    assert_includes JSON.parse(css_select("#reports-studio").first["data-page"])["features"], "accounts"
    sign_out owner
    sign_in create(:onboarded_user)
    get "/app/reports"
    payload = JSON.parse(css_select("#reports-studio").first["data-page"])
    refute_includes payload["features"], "accounts", "another person's accounts never count"
  end

  test "with the flag off, /app/reports is the existing page without the studio" do
    sign_in create(:onboarded_user)
    stub_method(Finance::Reports::Studio, :enabled?, false) do
      get "/app/reports"
    end
    assert_response :success
    assert_select "#reports-studio", 0
    assert_select "[data-reports-fallback]", 0
    assert_select "script[src^='/reports-studio.js']", 0
    assert_select "#report-metrics"
  end

  test "every studio endpoint requires sign-in" do
    uuid = SecureRandom.uuid
    [[:get, "/app/reports/facts?end=2026-01-31"], [:get, "/app/reports/preferences"], [:put, "/app/reports/preferences"],
      [:get, "/app/reports/saved"], [:post, "/app/reports/saved"], [:patch, "/app/reports/saved/#{uuid}"], [:delete, "/app/reports/saved/#{uuid}"],
      [:get, "/app/reports/snapshots"], [:post, "/app/reports/snapshots"], [:get, "/app/reports/snapshots/#{uuid}"],
      [:delete, "/app/reports/snapshots/#{uuid}"], [:get, "/app/reports/exports"], [:post, "/app/reports/exports"]].each do |verb, path|
      public_send(verb, path, params: {}, as: :json)
      assert_includes [302, 401], response.status, "#{verb} #{path}"
    end
    assert_equal 0, Finance::ReportDefinition.count
  end

  test "studio JSON writes are refused without the CSRF token" do
    user = create(:onboarded_user)
    sign_in user
    original = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true
    begin
      post "/app/reports/saved", params: saved_input, as: :json
      assert_includes [403, 422], response.status
      put "/app/reports/preferences", params: {preferences: {period: {preset: "this_month"}, comparison: "none", currency: "base", hiddenSections: []}}, as: :json
      assert_includes [403, 422], response.status
      post "/app/reports/exports", params: export_input, as: :json
      assert_includes [403, 422], response.status
      assert_equal 0, Finance::ReportDefinition.for_user(user).count
      assert_equal 0, Finance::ReportExport.for_user(user).count
    ensure
      ActionController::Base.allow_forgery_protection = original
    end
  end

  # --- facts --------------------------------------------------------------------------------------

  test "facts validates the window" do
    sign_in create(:onboarded_user)
    get "/app/reports/facts", params: {end: "2026-13-01"}, as: :json
    assert_response :unprocessable_entity
    get "/app/reports/facts", params: {start: "2026-02-01", end: "2026-01-01"}, as: :json
    assert_response :unprocessable_entity
    get "/app/reports/facts", params: {start: "2000-01-01", end: "2026-01-01"}, as: :json
    assert_response :unprocessable_entity, "over 20 years"
    get "/app/reports/facts", as: :json
    assert_response :unprocessable_entity, "end required"
  end

  test "facts calls the owner-scoped fact provider with the window" do
    user = create(:onboarded_user)
    sign_in user
    unless defined?(Finance::Reports::FactProvider)
      get "/app/reports/facts", params: {start: "2026-01-01", end: "2026-01-31"}, as: :json
      assert_response :service_unavailable
      return
    end
    seen = nil
    fake = Struct.new(:hash) { def to_h = hash }
    replacement = ->(**kwargs) {
      seen = kwargs
      fake.new({"schema" => "billie-report-facts/1", "transactions" => []})
    }
    stub_method(Finance::Reports::FactProvider, :new, replacement) do
      get "/app/reports/facts", params: {start: "2026-01-01", end: "2026-01-31"}, as: :json
    end
    assert_response :success
    assert_equal "billie-report-facts/1", response.parsed_body["schema"]
    assert_equal user, seen[:user]
    assert_equal Date.new(2026, 1, 1), seen[:start_date]
    assert_equal Date.new(2026, 1, 31), seen[:end_date]
    stub_method(Finance::Reports::FactProvider, :new, replacement) do
      get "/app/reports/facts", params: {end: "2026-01-31"}, as: :json
    end
    assert_response :success
    assert_equal Date.new(2006, 1, 31), seen[:start_date], "all history is bounded to 20 years"
  end

  # --- preferences --------------------------------------------------------------------------------

  test "preferences round-trip and are validated" do
    sign_in create(:onboarded_user)
    get "/app/reports/preferences", as: :json
    assert_response :success
    assert_nil response.parsed_body["preferences"]
    prefs = {period: {preset: "custom", start: "2026-01-01", end: "2026-03-31"}, comparison: "previous_year", currency: "EUR", hiddenSections: ["major_changes"]}
    put "/app/reports/preferences", params: {preferences: prefs}, as: :json
    assert_response :success
    get "/app/reports/preferences", as: :json
    assert_equal "custom", response.parsed_body.dig("preferences", "period", "preset")
    assert_equal ["major_changes"], response.parsed_body.dig("preferences", "hiddenSections")
    put "/app/reports/preferences", params: {preferences: prefs.merge(hiddenSections: ["nope"])}, as: :json
    assert_response :unprocessable_entity
    put "/app/reports/preferences", params: {preferences: prefs.merge(currency: "usd!")}, as: :json
    assert_response :unprocessable_entity
  end

  test "preferences are per person" do
    owner = create(:onboarded_user)
    sign_in owner
    put "/app/reports/preferences", params: {preferences: {period: {preset: "this_month"}, comparison: "none", currency: "base", hiddenSections: []}}, as: :json
    assert_response :success
    sign_out owner
    sign_in create(:onboarded_user)
    get "/app/reports/preferences", as: :json
    assert_nil response.parsed_body["preferences"]
  end

  # --- saved definitions --------------------------------------------------------------------------

  test "saved report CRUD with optimistic concurrency and soft delete" do
    user = create(:onboarded_user)
    sign_in user
    post "/app/reports/saved", params: saved_input, as: :json
    assert_response :created
    report = response.parsed_body["report"]
    assert_equal 0, report["revision"]
    assert_equal report["uuid"], report.dig("definition", "id")

    get "/app/reports/saved", as: :json
    assert_equal [report["uuid"]], response.parsed_body["reports"].map { |r| r["uuid"] }

    patch "/app/reports/saved/#{report["uuid"]}", params: {title: "Renamed", revision: 0}, as: :json
    assert_response :success
    assert_equal "Renamed", response.parsed_body.dig("report", "title")
    assert_equal 1, response.parsed_body.dig("report", "revision")

    patch "/app/reports/saved/#{report["uuid"]}", params: {title: "Stale", revision: 0}, as: :json
    assert_response :conflict
    assert_equal "conflict", response.parsed_body["error"]
    assert_equal "Renamed", response.parsed_body.dig("report", "title"), "the newer version is returned, not overwritten"
    assert_equal 1, response.parsed_body.dig("report", "revision")
    patch "/app/reports/saved/#{report["uuid"]}", params: {definition: definition_doc("Stale definition"), revision: 0}, as: :json
    assert_response :conflict
    assert_equal "My report", Finance::ReportDefinition.find_by(uuid: report["uuid"]).definition["title"], "a stale definition is not written"
    patch "/app/reports/saved/#{report["uuid"]}", params: {title: "No revision"}, as: :json
    assert_response :unprocessable_entity

    delete "/app/reports/saved/#{report["uuid"]}", as: :json
    assert_response :no_content
    assert Finance::ReportDefinition.find_by(uuid: report["uuid"]).deleted?, "soft delete"
    get "/app/reports/saved", as: :json
    assert_empty response.parsed_body["reports"]
  end

  test "saved reports refuse malformed definitions" do
    sign_in create(:onboarded_user)
    post "/app/reports/saved", params: saved_input.merge(definition: {schema: "other"}), as: :json
    assert_response :unprocessable_entity
    post "/app/reports/saved", params: saved_input.merge(kind: "nope"), as: :json
    assert_response :unprocessable_entity
  end

  test "another person's saved report, snapshot and export links are not found" do
    owner = create(:onboarded_user)
    sign_in owner
    post "/app/reports/saved", params: saved_input, as: :json
    uuid = response.parsed_body.dig("report", "uuid")
    post "/app/reports/snapshots", params: snapshot_input, as: :json
    snapshot = response.parsed_body.dig("snapshot", "uuid")
    sign_out owner

    sign_in create(:onboarded_user)
    get "/app/reports/saved", as: :json
    assert_empty response.parsed_body["reports"]
    patch "/app/reports/saved/#{uuid}", params: {title: "Mine now", revision: 0}, as: :json
    assert_response :not_found
    delete "/app/reports/saved/#{uuid}", as: :json
    assert_response :not_found
    get "/app/reports/snapshots", as: :json
    assert_empty response.parsed_body["snapshots"]
    get "/app/reports/snapshots/#{snapshot}", as: :json
    assert_response :not_found
    delete "/app/reports/snapshots/#{snapshot}", as: :json
    assert_response :not_found
    post "/app/reports/snapshots", params: snapshot_input.merge(reportUuid: uuid), as: :json
    assert_response :not_found
    post "/app/reports/exports", params: export_input.merge(reportUuid: uuid), as: :json
    assert_response :not_found
    post "/app/reports/exports", params: export_input.merge(snapshotUuid: snapshot), as: :json
    assert_response :not_found
    refute Finance::ReportDefinition.find_by(uuid: uuid).deleted?
    assert Finance::ReportSnapshot.exists?(uuid: snapshot)
  end

  test "export history and a reused uuid never cross people" do
    owner = create(:onboarded_user)
    sign_in owner
    post "/app/reports/saved", params: saved_input, as: :json
    uuid = response.parsed_body.dig("report", "uuid")
    post "/app/reports/exports", params: export_input, as: :json
    assert_response :created
    sign_out owner

    other = create(:onboarded_user)
    sign_in other
    get "/app/reports/exports", as: :json
    assert_empty response.parsed_body["exports"]
    post "/app/reports/saved", params: saved_input.merge(uuid: uuid, title: "Copy"), as: :json
    assert_response :created
    refute_equal uuid, response.parsed_body.dig("report", "uuid"), "an existing uuid is not taken over"
    assert_equal "My report", Finance::ReportDefinition.find_by(uuid: uuid).title
    assert_equal owner.id, Finance::ReportDefinition.find_by(uuid: uuid).user_id
  end

  # --- snapshots and exports ----------------------------------------------------------------------

  test "snapshots are created, listed, shown and deleted after detaching exports" do
    sign_in create(:onboarded_user)
    post "/app/reports/saved", params: saved_input, as: :json
    report = response.parsed_body.dig("report", "uuid")
    post "/app/reports/snapshots", params: snapshot_input.merge(reportUuid: report), as: :json
    assert_response :created
    snap = response.parsed_body["snapshot"]
    assert_equal report, snap["reportUuid"]
    assert_equal "2026-01-01", snap["periodStart"]
    assert_equal "USD", snap["currency"]

    get "/app/reports/snapshots", as: :json
    assert_equal [snap["uuid"]], response.parsed_body["snapshots"].map { |s| s["uuid"] }
    get "/app/reports/snapshots/#{snap["uuid"]}", as: :json
    assert_response :success
    assert_equal "billie-report-result/1", response.parsed_body.dig("snapshot", "result", "schema")

    post "/app/reports/exports", params: export_input.merge(reportUuid: report, snapshotUuid: snap["uuid"]), as: :json
    assert_response :created
    export = response.parsed_body["export"]
    assert_equal snap["uuid"], export["snapshotUuid"]

    delete "/app/reports/snapshots/#{snap["uuid"]}", as: :json
    assert_response :no_content
    refute Finance::ReportSnapshot.exists?(uuid: snap["uuid"])
    get "/app/reports/exports", as: :json
    listed = response.parsed_body["exports"].first
    assert_equal export["uuid"], listed["uuid"], "export history is kept"
    assert_nil listed["snapshotUuid"]
  end

  test "snapshots refuse a result that is not a report result" do
    sign_in create(:onboarded_user)
    post "/app/reports/snapshots", params: snapshot_input.merge(result: {schema: "x"}), as: :json
    assert_response :unprocessable_entity
  end

  test "exports record metadata only and validate it" do
    sign_in create(:onboarded_user)
    post "/app/reports/exports", params: export_input, as: :json
    assert_response :created
    assert_equal 1234, response.parsed_body.dig("export", "byteSize")
    row = Finance::ReportExport.last
    assert_equal "web", row.platform
    post "/app/reports/exports", params: export_input.merge(format: "exe"), as: :json
    assert_response :unprocessable_entity
    get "/app/reports/exports", as: :json
    assert_equal 1, response.parsed_body["exports"].size
  end

  private

  def definition_doc(title = "My report")
    {schema: "billie-report/1", title: title, period: {preset: "last_12_months"}, comparison: "none", currency: "base", filters: [],
     blocks: [{id: "income_expense", type: "section", section: "income_expense"}]}
  end

  def saved_input = {kind: "report", status: "saved", title: "My report", origin: "manual", templateKey: nil, definition: definition_doc}

  def snapshot_input
    {reportUuid: nil, title: "Snapshot", definition: definition_doc,
     result: {schema: "billie-report-result/1", calculationVersion: "reports-calc/1.0.0", policyVersion: "p1", provider: "rails",
              generatedAt: "2026-02-01T10:00:00Z", currency: "USD", exponent: 2, period: {start: "2026-01-01", end: "2026-01-31"},
              comparisonPeriod: nil, blocks: {}, quality: {missingRates: 0, uncategorized: 0, truncated: false, earliestData: nil, notes: []},
              exchangeRates: [], factsDigest: "a" * 64}}
  end

  def export_input
    {title: "My report", format: "pdf", scope: "report", filename: "my-report.pdf", byteSize: 1234, sha256: "b" * 64, status: "completed"}
  end

  def with_env(values)
    previous = values.keys.to_h { |key| [key, ENV[key]] }
    values.each { |key, value| value.nil? ? ENV.delete(key) : ENV[key] = value }
    yield
  ensure
    previous.each { |key, value| value.nil? ? ENV.delete(key) : ENV[key] = value }
  end
end
