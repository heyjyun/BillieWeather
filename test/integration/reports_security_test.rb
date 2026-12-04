require "test_helper"
require_relative "../support/billie_method_stub"

# Reports 2.0 security across every endpoint (web + desktop API): a manifest of every route so a new one cannot
# ship untested, authentication on each, CSRF on every web JSON write, request-size bounds, and owner scoping of
# what the AI endpoints record. Saved/snapshot/export owner scoping is in reports_studio_test.rb, sync isolation
# in client_api_reports_test.rb and test/services/finance/reports/sync_test.rb.
class ReportsSecurityTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar
  include BillieMethodStub

  PASSWORD = "a-long-test-password-1"
  UUID = "00000000-0000-4000-8000-000000000000"
  WEB = [%w[GET /app/reports/facts], %w[GET /app/reports/preferences], %w[PUT /app/reports/preferences], %w[GET /app/reports/saved],
    %w[POST /app/reports/saved], %W[PATCH /app/reports/saved/#{UUID}], %W[DELETE /app/reports/saved/#{UUID}], %w[GET /app/reports/snapshots],
    %w[POST /app/reports/snapshots], %W[GET /app/reports/snapshots/#{UUID}], %W[DELETE /app/reports/snapshots/#{UUID}], %w[GET /app/reports/exports],
    %w[POST /app/reports/exports], %w[POST /app/reports/resolve], %w[POST /app/reports/commentary], %w[POST /app/reports/signals]].freeze
  CLIENT = [%w[GET /api/client/v1/reports/sync], %w[POST /api/client/v1/reports/sync], %w[POST /api/client/v1/reports/resolve],
    %w[POST /api/client/v1/reports/commentary], %w[POST /api/client/v1/reports/signals]].freeze

  setup do
    @user = create(:onboarded_user, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
    @other = create(:onboarded_user, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
  end

  def routes_under(prefix)
    Rails.application.routes.routes.filter_map do |route|
      path = route.path.spec.to_s.delete_suffix("(.:format)")
      next unless path.start_with?(prefix) && route.verb.present?
      [route.verb, path.sub(":uuid", UUID)]
    end.uniq.sort
  end

  def token_for(user)
    post "/api/client/v1/session", params: {email: user.email, password: PASSWORD}, as: :json
    {"Authorization" => "Bearer #{response.parsed_body.fetch("token")}", "X-Billie-Platform" => "windows"}
  end

  test "the manifest lists every Reports 2.0 route" do
    assert_equal WEB.sort, routes_under("/app/reports/")
    assert_equal CLIENT.sort, routes_under("/api/client/v1/reports/")
  end

  test "every web endpoint requires sign-in and every desktop endpoint a valid token" do
    WEB.each do |verb, path|
      process verb.downcase.to_sym, path, params: {}, as: :json
      assert_includes [302, 401], response.status, "#{verb} #{path}"
    end
    CLIENT.each do |verb, path|
      process verb.downcase.to_sym, path, params: {}, as: :json
      assert_response :unauthorized, "#{verb} #{path}"
      process verb.downcase.to_sym, path, params: {}, as: :json, headers: {"Authorization" => "Bearer not-a-token"}
      assert_response :unauthorized, "#{verb} #{path} (bad token)"
    end
    assert_equal 0, Finance::ReportSignal.count
    assert_equal 0, Finance::ReportDefinition.count
  end

  test "every web JSON write is refused without the CSRF token" do
    sign_in @user
    original = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true
    begin
      WEB.reject { |verb, _| verb == "GET" }.each do |verb, path|
        process verb.downcase.to_sym, path, params: {text: "Spending Breakdown", signal: "report_exported", detail: {format: "pdf"}}, as: :json
        assert_includes [403, 422], response.status, "#{verb} #{path}"
      end
    ensure
      ActionController::Base.allow_forgery_protection = original
    end
    assert_equal 0, Finance::ReportSignal.count
  end

  test "request bodies are bounded" do
    sign_in @user
    get "/app/reports"
    huge = {text: "x", padding: "a" * (Finance::Reports::AiEndpoints::MAX_BODY + 1)}
    post "/app/reports/resolve", params: huge, as: :json
    assert_includes [400, 413], response.status
    post "/app/reports/saved", params: {padding: "a" * (Finance::ReportsStudioController::MAX_BODY + 1)}, as: :json
    assert_equal 413, response.status
    post "/app/reports/resolve", params: {text: "a" * 2001}, as: :json
    assert_response :unprocessable_entity
  end

  test "AI endpoints act only for the authenticated person (web session and desktop token)" do
    headers = token_for(@other)
    sign_in @user
    get "/app/reports"
    post "/app/reports/signals", params: {signal: "report_exported", detail: {format: "csv"}}, as: :json
    assert_response :success
    post "/api/client/v1/reports/signals", params: {signal: "report_exported", detail: {format: "pdf"}}, headers: headers, as: :json
    assert_response :success
    assert_equal ["csv"], Finance::ReportSignal.for_user(@user).pluck(:format)
    assert_equal ["pdf"], Finance::ReportSignal.for_user(@other).pluck(:format)
    # A learned template from a thumbs-up belongs to its approver only.
    definition = Finance::Reports::Registry.definition_from_template("spending_breakdown")
    2.times { post "/api/client/v1/reports/signals", params: {signal: "feedback_positive", detail: {requestText: "my dining", definition: definition}}, headers: headers, as: :json }
    assert_equal 0, Finance::ReportDefinition.for_user(@user).count
    assert_equal 1, Finance::ReportDefinition.for_user(@other).where(origin: "learned").count
  end

  test "commentary never reads stored data: an AI-unavailable answer is nil and nothing is recorded for another person" do
    sign_in @user
    get "/app/reports"
    stub_method(Ai::Router, :available?, false) do
      post "/app/reports/commentary", params: {definition: {title: "x"}, result: {factsDigest: "b" * 64, blocks: {}}}, as: :json
    end
    assert_response :success
    assert_nil response.parsed_body["commentary"]
    assert_equal 0, Finance::ReportSignal.for_user(@other).count
  end
end
