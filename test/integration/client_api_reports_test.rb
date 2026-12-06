require "test_helper"
require_relative "../support/billie_method_stub"

# Reports 2.0 desktop API: bearer auth, sync with conflict detection, owner isolation, and the AI endpoints.
class ClientApiReportsTest < ActionDispatch::IntegrationTest
  include BillieMethodStub

  PASSWORD = "a-long-test-password-1"
  DEFINITION = {"schema" => "billie-report/1", "title" => "Dining", "period" => {"preset" => "last_3_months"}, "comparison" => "none",
                "currency" => "base", "filters" => [], "blocks" => [{"id" => "s1", "type" => "section", "section" => "data_quality"}]}.freeze

  setup do
    @user = create(:onboarded_user, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
    @other = create(:onboarded_user, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
  end

  def auth(user = @user)
    post "/api/client/v1/session", params: {email: user.email, password: PASSWORD}, as: :json
    {"Authorization" => "Bearer #{response.parsed_body.fetch("token")}", "X-Billie-Platform" => "windows"}
  end

  test "requires a token" do
    get "/api/client/v1/reports/sync", as: :json
    assert_response :unauthorized
  end

  test "push, pull, conflict and tombstone round trip, isolated per person" do
    headers = auth
    uuid = SecureRandom.uuid
    post "/api/client/v1/reports/sync", params: {changes: [{uuid: uuid, baseRevision: nil, title: "A", definition: DEFINITION}]}, headers: headers, as: :json
    assert_response :success
    assert_equal 0, response.parsed_body["applied"].sole["revision"]
    post "/api/client/v1/reports/sync", params: {changes: [{uuid: uuid, baseRevision: 0, title: "B", definition: DEFINITION}]}, headers: headers, as: :json
    post "/api/client/v1/reports/sync", params: {changes: [{uuid: uuid, baseRevision: 0, title: "stale", definition: DEFINITION}]}, headers: headers, as: :json
    assert_equal "B", response.parsed_body["conflicts"].sole.dig("server", "title")
    get "/api/client/v1/reports/sync", headers: headers, as: :json
    assert_equal [uuid], response.parsed_body["definitions"].map { |d| d["uuid"] }
    get "/api/client/v1/reports/sync", headers: auth(@other), as: :json
    assert_empty response.parsed_body["definitions"]
    post "/api/client/v1/reports/sync", params: {changes: "nope"}, headers: headers, as: :json
    assert_response :unprocessable_entity
  end

  test "resolve and signals work over the API and record the device platform" do
    headers = auth
    post "/api/client/v1/reports/resolve", params: {text: "Budget versus Actual"}, headers: headers, as: :json
    assert_response :success
    assert_equal 0, response.parsed_body["level"]
    post "/api/client/v1/reports/signals", params: {signal: "visualization_changed", detail: {visualization: "donut"}}, headers: headers, as: :json
    assert_response :success
    assert_equal [["visualization_changed", "windows", "donut"]], Finance::ReportSignal.for_user(@user).where(signal: "visualization_changed").pluck(:signal, :platform, :visualization)
  end

  test "404 while the studio flag is off" do
    headers = auth
    stub_method(Finance::Reports::Studio, :enabled?, false) do
      get "/api/client/v1/reports/sync", headers: headers, as: :json
      assert_response :not_found
    end
  end
end
