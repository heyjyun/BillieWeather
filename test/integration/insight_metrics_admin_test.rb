require "test_helper"
require "support/community_support_helpers"

# Support Admin › AI Insight Metrics. Administrators only, mirrors CommandIntelligenceAdminTest's pattern.
class InsightMetricsAdminTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include CommunitySupportHelpers

  setup do
    @admin = create(:onboarded_user, usage_region: "US")
    @person = create(:onboarded_user, usage_region: "US")
  end

  def as_admin(&block) = with_env("BILLIE_ADMIN_OWNER_IDS" => @admin.finance_owner_uid) {
    sign_in(@admin)
    block.call
  }

  test "an ordinary person gets a 404" do
    sign_in @person
    get admin_insight_metrics_path
    assert_response :not_found
  end

  test "an unauthenticated visitor is sent to sign in, not shown the page" do
    get admin_insight_metrics_path
    assert_redirected_to new_user_session_path
  end

  test "an administrator sees the metrics page with no insight data" do
    as_admin do
      get admin_insight_metrics_path
      assert_response :success
    end
  end

  test "the days window parameter is honored and defaults safely for an unknown value" do
    as_admin do
      get admin_insight_metrics_path(days: "7")
      assert_response :success
      get admin_insight_metrics_path(days: "not-a-number")
      assert_response :success
    end
  end
end
