require "test_helper"

# Financial Overview redesign: always-on contextual AI Insight, simplified filters, ledger abstraction.
class FinancialOverviewRedesignTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    sign_in @user
  end

  def context
    JSON.parse(css_select("#financial-overview").first["data-context"])
  end

  test "opens on This month unless a range is explicit, and offers one ledger only" do
    travel_to Time.zone.local(2026, 11, 18, 12) do
      get finance_dashboard_path
      assert_response :success
      ctx = context
      assert_equal "this_month", ctx.dig("initial", "period", "preset")
      assert_equal "2026-11-01", ctx.dig("initial", "period", "startDate")
      assert_equal false, ctx["periodExplicit"]
      # One logical ledger: the client hides the Ledger choice; no device or database names are listed.
      assert_equal 1, ctx["ledgers"].size

      get finance_dashboard_path, params: {preset: "all_time"}
      assert_equal "all_time", context.dig("initial", "period", "preset")
      assert_equal true, context["periodExplicit"]
    end
  end

  test "the JSON sections keep treating a missing range as all time" do
    get finance_dashboard_path(format: :json), params: {section: "flow"}
    assert_response :success
  end

  test "summary returns all fast sections with their existing shapes" do
    filters = {preset: "this_month", currency: "USD"}
    get finance_dashboard_path(format: :json), params: filters.merge(section: "summary")
    assert_response :success
    summary = response.parsed_body
    sections = %w[bills budget flow insight position recent spending]
    assert_equal sections, summary.keys.sort
    sections.each do |section|
      get finance_dashboard_path(format: :json), params: filters.merge(section: section)
      assert_response :success
      assert_equal JSON.generate(summary.fetch(section)), response.body
    end
  end

  test "AI Insight recommendations are always computed, and a stored legacy switch no longer hides them" do
    profile = Finance::Profile.find_or_create_by!(user: @user)
    profile.update!(assistant_state: {"enabled" => false, "organization" => false, "planning" => false, "account" => {"status" => "dismissed"}})

    get finance_dashboard_path
    assert_select "#financial-overview"
    assert_select "#financial-overview[data-assistant-enabled]", count: 0
    assert_select "[data-next-step-options]", count: 1
    get finance_transactions_path
    assert_select "[data-next-step-options]", count: 1, message: "contextual recommendations mount on every financial page"

    get finance_next_steps_path, as: :json
    assert response.parsed_body["facts"], "recommendations are computed without any activation"
    assert_equal({"account" => {"status" => "dismissed"}}, response.parsed_body["state"], "individual dismissals survive; retired switches are not sent")

    # Writes of the retired switches are accepted and ignored, and the next real write drops them.
    patch finance_next_steps_path, params: {key: "enabled", value: false}, as: :json
    assert_response :success
    patch finance_next_steps_path, params: {key: "import", value: {status: "dismissed"}}, as: :json
    assert_response :success
    assert_equal({"account" => {"status" => "dismissed"}, "import" => {"status" => "dismissed"}}, profile.reload.assistant_state)
  end

  test "Settings has no AI Assistant Bar section or recommendation visibility switches" do
    get finance_settings_path
    assert_response :success
    assert_select "#settings-assistant-bar", count: 0
    assert_no_match(/AI Assistant Bar|Account and transaction suggestions|Budget, report and forecast suggestions/, response.body)
  end

  test "a nickname that is itself a greeting is not repeated after the greeting" do
    morning = Time.zone.local(2026, 11, 18, 9)
    assert_equal "Good morning!", Personalization.greeting(name: "hello", time: morning)
    assert_equal "Good morning!", Personalization.greeting(name: " Hi! ", time: morning)
    assert_equal "Good morning, Jyun!", Personalization.greeting(name: "Jyun", time: morning)
    assert_equal "Good morning, Hello Kitty!", Personalization.greeting(name: "Hello Kitty", time: morning)
  end
end
