require "test_helper"
require_relative "../../support/managed_ai_helpers"

class Finance::InsightsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include ManagedAiHelpers

  setup do
    @user = create(:onboarded_user)
    sign_in @user
  end

  # `rails-controller-testing` (assigns) isn't in this Gemfile, so these exercise the computed reason
  # the same way InsightsController#load_insights does, then confirm the page renders the
  # reason-specific message (never the same generic "not connected yet" line regardless of why) in
  # every AI-availability state @ai_unavailable_reason can produce.
  test "show renders successfully with no managed AI configured (service_unavailable)" do
    assert_equal "service_unavailable", Finance::InsightGenerator.ai_unavailable_reason(@user)
    get finance_insights_path
    assert_response :success
    assert_match "Billie is not connected yet", response.body
  end

  test "show renders successfully when a tier is configured but the user hasn't turned on managed AI (ai_disabled)" do
    with_managed do
      assert_equal "ai_disabled", Finance::InsightGenerator.ai_unavailable_reason(@user)
      get finance_insights_path
      assert_response :success
      assert_match "Billie is turned off in AI settings", response.body
      assert_no_match "Billie is not connected yet", response.body
    end
  end

  test "show renders successfully once AI is actually available (no reason)" do
    @user.update!(managed_ai_consented_at: Time.current)
    with_managed do
      assert_nil Finance::InsightGenerator.ai_unavailable_reason(@user)
      get finance_insights_path
      assert_response :success
    end
  end
end
