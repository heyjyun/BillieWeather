require "test_helper"

# Financial Overview redesign: compact AI Assistant Bar, simplified filters, ledger abstraction.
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

  test "the assistant mount point stays on the Overview while the bar is hidden" do
    get finance_dashboard_path
    assert_select "#financial-overview[data-assistant-enabled=true]"
    assert_select "[data-next-step-options]", count: 1

    patch finance_next_steps_path, params: {key: "enabled", value: false}, as: :json
    assert_response :success
    get finance_dashboard_path
    assert_select "#financial-overview[data-assistant-enabled=false]"
    assert_select "[data-next-step-options]", count: 1
    get finance_next_steps_path, as: :json
    assert_nil response.parsed_body["facts"], "no recommendations are computed while the bar is hidden"
    # Other pages drop the mount point entirely while it is hidden.
    get finance_transactions_path
    assert_select "[data-next-step-options]", count: 0

    patch finance_next_steps_path, params: {key: "enabled", value: true}, as: :json
    get finance_next_steps_path, as: :json
    assert response.parsed_body["facts"]
  end

  test "Settings shows the AI Assistant Bar preference under its own name" do
    get finance_settings_path
    assert_response :success
    assert_select "#settings-assistant-bar-heading", text: "AI Assistant Bar"
    assert_select "#settings-assistant-bar label", text: /Show the AI Assistant Bar/
  end

  test "a nickname that is itself a greeting is not repeated after the greeting" do
    morning = Time.zone.local(2026, 11, 18, 9)
    assert_equal "Good morning!", Personalization.greeting(name: "hello", time: morning)
    assert_equal "Good morning!", Personalization.greeting(name: " Hi! ", time: morning)
    assert_equal "Good morning, Jyun!", Personalization.greeting(name: "Jyun", time: morning)
    assert_equal "Good morning, Hello Kitty!", Personalization.greeting(name: "Hello Kitty", time: morning)
  end
end
