require "application_system_test_case"
require "support/billie_method_stub"
require "support/managed_ai_helpers"

# The global Ask Billie panel in a real browser. The provider is MOCKED (streamed chunks).
class AskBillieWidgetTest < ApplicationSystemTestCase
  include BillieMethodStub
  include ManagedAiHelpers

  def mocked_adapter(chunks)
    adapter = Ai::Adapters::OpenaiChat.new(provider: "gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
      api_key: "synthetic", model: ManagedAiHelpers::MODELS["S3"], retries: 0)
    adapter.define_singleton_method(:perform_stream) do |_request, _uri, timeout:, cancel:, on_delta:|
      chunks.each(&on_delta)
      Ai::Response.new(text: chunks.join, input_tokens: 5, output_tokens: 3, model: ManagedAiHelpers::MODELS["S3"], provider: "gemini")
    end
    adapter
  end

  test "the panel opens, minimizes, expands, streams an answer, survives navigation and closes with Escape" do
    person = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US")
    with_managed do
      stub_method(Ai::LayerConfig, :adapter, mocked_adapter(["Keep ", "a cash buffer."])) do
        login_as(person, scope: :user)
        visit finance_dashboard_path(locale: "en")
        within("#ask-billie-widget") do
          find("[data-abw-launcher]").click
          assert_selector "#ask-billie-panel[role=dialog]"
          assert_text "General answers only"
          assert_button "Will my business run out of cash next month?"

          find("[data-abw-minimize]").click
          assert_no_selector "[data-abw-input]"
          find("[data-abw-launcher]").click
          assert_selector "[data-abw-input]"

          find("[data-abw-maximize]").click
          assert_selector "[data-abw-maximize][aria-pressed=true]"

          check "Use my financial data"
          assert_text "Using your financial data"
          uncheck "Use my financial data"

          find("[data-abw-input]").set("How can I improve my business cash flow?")
          find("[data-abw-send]").click
          assert_text "Keep a cash buffer."
        end
        assert_equal 2, person.finance_assistant_messages.count

        # A full page load keeps the panel open and the conversation (stored on the server).
        visit finance_transactions_path(locale: "en")
        within("#ask-billie-widget") do
          assert_selector "#ask-billie-panel"
          assert_text "Keep a cash buffer."
          find("[data-abw-input]").send_keys(:escape)
          assert_no_selector "#ask-billie-panel"
          assert_selector "[data-abw-launcher]"
        end
        assert_equal "ask-billie-panel", page.evaluate_script("document.activeElement.getAttribute('aria-controls')")
      end
    end
  end
end
