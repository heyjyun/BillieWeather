require "test_helper"
require_relative "../support/managed_ai_helpers"
require_relative "../support/billie_method_stub"

class FinanceInsightChatTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieMethodStub
  include ManagedAiHelpers

  class HttpDouble
    attr_accessor :use_ssl, :open_timeout, :read_timeout, :write_timeout, :max_retries
    attr_reader :requests

    def initialize(response)
      @response = response
      @requests = []
    end

    def request(request)
      @requests << request
      @response
    end
  end

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent)
  end

  test "chat requires sign in" do
    post chat_finance_insights_path, params: {consent: "1", messages: [{role: "user", content: "Hi"}]}, as: :json
    assert_response :unauthorized
  end

  test "insights page shows the chat box when AI is configured and a notice otherwise" do
    # The embedded chat is the page's conversation only when the global Ask Billie widget is off; with the
    # widget on, the page has exactly one conversation (the widget) — see insights_controller_test.rb.
    previous = ENV[Finance::AskBillieGlobal::FLAG]
    ENV[Finance::AskBillieGlobal::FLAG] = "0"
    sign_in @user
    with_managed(s3: nil) do
      get finance_insights_path
      assert_response :success
      assert_select "#ask-billie"
      assert_select "[data-insight-chat]", count: 0
    end
    with_managed do
      get finance_insights_path
      assert_select "[data-insight-chat] textarea[data-chat-input]"
      assert_select "[data-insight-chat] [data-chat-consent]"
      assert_select "[data-chat-suggestion]", minimum: 1
    end
  ensure
    ENV[Finance::AskBillieGlobal::FLAG] = previous
  end

  test "with the global Ask Billie widget on, the insights page has the widget and no second chat" do
    sign_in @user
    with_managed do
      get finance_insights_path
      assert_response :success
      assert_select "[data-ask-billie-widget]", count: 1
      assert_select "#ask-billie", count: 0
      assert_select "[data-insight-chat]", count: 0
    end
  end

  test "chat returns the AI answer as JSON" do
    sign_in @user
    body = JSON.generate(choices: [{finish_reason: "stop", message: {content: "Housing was your largest category."}}])
    response = Net::HTTPOK.new("1.1", "200", "OK")
    response.define_singleton_method(:body) { body }
    http = HttpDouble.new(response)
    with_managed do
      stub_method(Net::HTTP, :new, http) do
        post chat_finance_insights_path, params: {consent: "1", messages: [{role: "user", content: "What did I spend most on?"}]}, as: :json
      end
    end
    assert_response :success
    assert_equal "Housing was your largest category.", response_json["answer"]
    assert_equal 1, http.requests.length
  end

  test "chat without consent is rejected without contacting the AI" do
    sign_in @user
    with_managed do
      stub_method(Net::HTTP, :new, ->(*) { flunk "No consent must mean no external request" }) do
        post chat_finance_insights_path, params: {messages: [{role: "user", content: "Hi"}]}, as: :json
      end
    end
    assert_response :unprocessable_entity
    assert_equal I18n.t("billie.insight_chat.errors.consent_required"), response_json["error"]
  end

  private

  def response_json = JSON.parse(@response.body)
end
