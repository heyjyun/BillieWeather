require "test_helper"
require "support/community_support_helpers"

# Support Admin › BillieWeather AI shows internal usage and cost to operators only, and ordinary Settings show no
# AI usage-limit fields while the owner's open-access window runs (Ai::AccessPolicy).
class AiAdminUsageTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include CommunitySupportHelpers

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US")
    Ai::UsageEvent.create!(user: @user, route: "managed", provider: "gemini", model: "gemini-3.8-flash", task: "chat", status: "ok",
      input_tokens: 120, output_tokens: 30, cost_micros: 405, accounted_cost_micros: 405, duration_ms: 900, runtime_environment: "test")
  end

  test "operators see per-person usage and system cost; ordinary people get a 404" do
    sign_in @user
    get admin_ai_catalog_path
    assert_response :not_found
    admin = create(:onboarded_user, usage_region: "US", otp_secret: User.generate_otp_secret, otp_required_for_login: true)
    with_env("BILLIE_ADMIN_OWNER_IDS" => admin.finance_owner_uid) do
      sign_in admin
      get admin_ai_catalog_path
      assert_response :success
      assert_select "[data-ai-admin-usage]"
      assert_select "[data-ai-usage='by_user'] th", text: /#{Regexp.escape(@user.email)}/
      assert_includes response.body, "$0.0004"
    end
  end

  test "ordinary Settings hide AI usage-limit fields only during the open-access window" do
    sign_in @user
    with_env("BILLIE_AI_OPEN_ACCESS_UNTIL" => 1.hour.from_now.utc.iso8601) do
      get finance_settings_category_path("features")
      assert_response :success
      assert_select "#ai-official-token-limit", 0
      assert_select "#ai-official-spend-limit", 0
      refute_includes response.body, "data-ai-admin-usage"
    end
    with_env("BILLIE_AI_OPEN_ACCESS_UNTIL" => nil) do
      get finance_settings_category_path("features")
      assert_select "#ai-official-token-limit", 1
    end
  end
end
