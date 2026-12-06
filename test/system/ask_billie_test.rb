require "application_system_test_case"
require "support/billie_method_stub"
require "support/managed_ai_helpers"

class AskBillieTest < ApplicationSystemTestCase
  include BillieMethodStub
  include ManagedAiHelpers

  test "Ask Billie previews an agent proposal and lets the person apply and undo it" do
    person = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US")
    statement = person.finance_statements.create!(filename: "synthetic.csv", currency: "USD", sha256: "f" * 64, transaction_count: 1)
    row = person.finance_transactions.create!(statement: statement, booked_on: Date.current, description: "SYNTHETIC CAFE", amount: "-5", category: "Uncategorized")
    # Chat and agent tasks run on the managed S3 tier (Gemini through its OpenAI-compatible endpoint).
    adapter = Ai::Adapters::OpenaiChat.new(provider: "gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
      api_key: "synthetic", model: ManagedAiHelpers::MODELS["S3"], retries: 0)
    call = ->(id, name, arguments) { {role: "assistant", content: "", tool_calls: [{id: id, type: "function", function: {name: name, arguments: JSON.generate(arguments)}}]} }
    answers = [
      call.call("read_1", "billie_financial_summary", {}),
      call.call("call_1", "billie_command_transaction_recategorize", {query: "SYNTHETIC CAFE", category: "Food & dining"}),
      {role: "assistant", content: "Review this change."}
    ]
    adapter.define_singleton_method(:perform) do |_request, _uri, timeout:|
      response = Net::HTTPOK.new("1.1", "200", "OK")
      body = JSON.generate(choices: [{message: answers.shift, finish_reason: "stop"}], usage: {prompt_tokens: 10, completion_tokens: 2})
      response.define_singleton_method(:body) { body }
      response
    end

    # The inline Ask Billie chat (agent proposals with apply/undo) is the one-conversation-per-page fallback shown
    # only when the global widget is hidden (the BILLIE_FEATURE_ASK_BILLIE_GLOBAL=0 kill switch); the widget
    # shows proposals read-only. So this test runs with the widget switched off.
    with_managed_env("BILLIE_FEATURE_ASK_BILLIE_GLOBAL" => "0") do
      with_managed do
        stub_method(Ai::LayerConfig, :adapter, adapter) do
          login_as(person, scope: :user)
          visit finance_insights_path(locale: "en")
          within("#ask-billie") do
            check "I agree to share this conversation", exact: false
            find("[data-chat-input]").set("Tidy my cafe purchase")
            find("[data-chat-send]").click
            assert_text "Review this change."
            assert_text "BillieWeather AI (Google Gemini)"
            assert_selector "table caption", text: "USD"
            assert_selector "table tbody td", text: "5.00"
            assert_text "Tokens · 36"
            within("[data-chat-proposal]") do
              assert_text "SYNTHETIC CAFE"
              assert_text "Uncategorized → Food & dining"
              assert_equal "Uncategorized", row.reload.category
              click_button "Apply change"
              assert_button "Undo"
              assert_equal "Food & dining", row.reload.category
              click_button "Undo"
              assert_no_button "Undo"
              assert_equal "Uncategorized", row.reload.category
            end
          end
        end
      end
    end
  end
end
