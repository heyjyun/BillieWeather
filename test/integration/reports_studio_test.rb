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

  private

  def with_env(values)
    previous = values.keys.to_h { |key| [key, ENV[key]] }
    values.each { |key, value| value.nil? ? ENV.delete(key) : ENV[key] = value }
    yield
  ensure
    previous.each { |key, value| value.nil? ? ENV.delete(key) : ENV[key] = value }
  end
end
