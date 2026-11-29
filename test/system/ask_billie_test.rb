require "application_system_test_case"
require "support/billie_method_stub"

class AskBillieTest < ApplicationSystemTestCase
  include BillieMethodStub

  test "Ask Billie previews an agent proposal and lets the person apply and undo it" do
    person = create(:onboarded_user, usage_region: "US")
    statement = person.finance_statements.create!(filename: "synthetic.csv", currency: "USD", sha256: "f" * 64, transaction_count: 1)
    row = person.finance_transactions.create!(statement: statement, booked_on: Date.current, description: "SYNTHETIC CAFE", amount: "-5", category: "Uncategorized")
    adapter = Ai::Adapters::OpenaiResponses.new(provider: "billieweather", base_url: "https://api.openai.com/v1",
      api_key: "synthetic", model: "fixtures", retries: 0)
    answers = [
      {type: "function_call", call_id: "read_1", name: "billie_financial_summary", arguments: "{}"},
      {type: "function_call", call_id: "call_1", name: "billie_transactions_categorize",
       arguments: JSON.generate(query: "SYNTHETIC CAFE", category: "Food & dining")},
      {type: "message", content: [{type: "output_text", text: "Review this change."}]}
    ]
    adapter.define_singleton_method(:perform) do |_request, _uri, timeout:|
      response = Net::HTTPOK.new("1.1", "200", "OK")
      body = JSON.generate(status: "completed", output: [answers.shift], usage: {input_tokens: 10, output_tokens: 2})
      response.define_singleton_method(:body) { body }
      response
    end

    stub_method(Ai::Managed, :api_key, "synthetic") do
      stub_method(Ai::Managed, :model, "fixtures") do
        stub_method(Ai::Managed, :adapter, adapter) do
          login_as(person, scope: :user)
          visit finance_insights_path(locale: "en")
          within("#ask-billie") do
            check "I agree to share this conversation", exact: false
            find("[data-chat-input]").set("Tidy my cafe purchase")
            find("[data-chat-send]").click
            assert_text "Review this change."
            assert_text "BillieWeather AI (OpenAI)"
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
