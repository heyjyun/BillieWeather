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
  # AI Insight 2.0: one conversation per page. With the layout's global Ask Billie widget on (the
  # default), the embedded chat is not rendered and the personalized suggestion is handed to the widget.
  test "show hands the suggestion to the global Ask Billie widget instead of rendering a second chat" do
    Finance::InsightSuggestion.stub(:for, "How did dining change this month?") do
      get finance_insights_path
    end
    assert_response :success
    page = Nokogiri::HTML(response.body)
    assert page.at_css("[data-ask-billie-widget]"), "global widget should be on the page"
    assert_nil page.at_css("section#ask-billie"), "embedded chat must not compete with the global widget"
    assert_equal "How did dining change this month?", page.at_css("#insight-cards")["data-ask-suggestion"]
  end

  test "show falls back to the embedded chat when the global widget is off" do
    previous = ENV[Finance::AskBillieGlobal::FLAG]
    ENV[Finance::AskBillieGlobal::FLAG] = "0"
    Finance::InsightSuggestion.stub(:for, "How did dining change this month?") do
      get finance_insights_path
    end
    assert_response :success
    page = Nokogiri::HTML(response.body)
    assert_nil page.at_css("[data-ask-billie-widget]")
    assert page.at_css("section#ask-billie"), "embedded chat is the only conversation when the widget is off"
    assert_nil page.at_css("#insight-cards")["data-ask-suggestion"]
  ensure
    ENV[Finance::AskBillieGlobal::FLAG] = previous
  end

  test "the cards bundle receives fully localized copy, including grouping and Learning tab headings" do
    @user.update_column(:locale, "ja")
    get finance_insights_path
    assert_response :success
    copy = JSON.parse(Nokogiri::HTML(response.body).at_css("#insight-cards")["data-copy"])
    assert_equal %w[actionable priority recommendations risksAndOpportunities trends], copy["groups"].keys.sort
    assert_equal "傾向と所見", copy["groups"]["trends"]
    assert_equal "学習履歴", copy["learningHistoryTitle"]
    %w[emptyHint askBillie loading confidence summaryTitle learningConfirmedTitle learningPendingTitle learningEmpty learningReject learningFeedbackSummary].each do |key|
      assert copy[key].present?, "#{key} missing from data-copy"
    end
    assert_no_match(/translation missing/i, copy.to_json)
  end
end
