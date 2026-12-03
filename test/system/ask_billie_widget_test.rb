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
          # First use: the one-time consent prompt, no checkbox, and nothing can be sent yet.
          assert_text "Can Ask Billie use your financial data?"
          assert_text "BillieWeather AI (Google Gemini)"
          assert_no_selector "input[type=checkbox]"
          assert_selector "[data-abw-send]:disabled"
          click_button "Continue without financial data"
          assert_no_text "Can Ask Billie use your financial data?"
          assert_text "Financial data: not used"
          assert_selector "[data-abw-send]:enabled"
          assert_button "Will my business run out of cash next month?"

          find("[data-abw-minimize]").click
          assert_no_selector "[data-abw-input]"
          find("[data-abw-launcher]").click
          assert_selector "[data-abw-input]"

          find("[data-abw-maximize]").click
          assert_selector "[data-abw-maximize][aria-pressed=true]"

          find("[data-abw-input]").set("How can I improve my business cash flow?")
          find("[data-abw-send]").click
          assert_text "Keep a cash buffer."
          click_button "Helpful", exact: true
          assert_selector "button[data-rating=helpful][aria-pressed=true]"
        end
        assert_equal 2, person.finance_assistant_messages.count
        assert_equal "denied", person.reload.ask_billie_financial_access

        # A full page load keeps the panel open and the conversation (stored on the server).
        visit finance_transactions_path(locale: "en")
        within("#ask-billie-widget") do
          assert_selector "#ask-billie-panel"
          assert_text "Keep a cash buffer."
          assert_selector "button[data-rating=helpful][aria-pressed=true]"
          click_button "Helpful", exact: true
          assert_selector "button[data-rating=helpful][aria-pressed=false]"
          assert_no_text "Can Ask Billie use your financial data?", wait: 0.5
          find("[data-abw-input]").send_keys(:escape)
          assert_no_selector "#ask-billie-panel"
          assert_selector "[data-abw-launcher]"
        end
        assert_equal "ask-billie-panel", page.evaluate_script("document.activeElement.getAttribute('aria-controls')")
      end
    end
  end

  test "a permission already set in Settings skips the prompt; allowing in the prompt persists across pages" do
    configured = create(:onboarded_user, usage_region: "US", ask_billie_financial_access: "allowed", ask_billie_financial_access_at: Time.current)
    fresh = create(:onboarded_user, usage_region: "US")
    with_managed do
      login_as(configured, scope: :user)
      visit finance_dashboard_path(locale: "en")
      within("#ask-billie-widget") do
        find("[data-abw-launcher]").click
        assert_text "Financial data: allowed"
        assert_no_text "Can Ask Billie use your financial data?"
        assert_selector "[data-abw-send]:enabled"
      end

      using_session(:fresh_person) do
        login_as(fresh, scope: :user)
        visit finance_dashboard_path(locale: "en")
        within("#ask-billie-widget") do
          find("[data-abw-launcher]").click
          click_button "Allow financial data"
          assert_text "Financial data: allowed"
        end
        assert_equal "allowed", fresh.reload.ask_billie_financial_access
        # The panel stays open across the page load; the decision is not asked again.
        visit finance_transactions_path(locale: "en")
        within("#ask-billie-widget") do
          assert_text "Financial data: allowed"
          assert_no_text "Can Ask Billie use your financial data?"
        end
      end
    end
  end

  test "an unavailable AI service shows an accurate message and no enabled Send button, in light and dark mode" do
    person = create(:onboarded_user, usage_region: "US", ask_billie_financial_access: "denied", ask_billie_financial_access_at: Time.current)
    login_as(person, scope: :user)
    visit finance_dashboard_path(locale: "en")
    within("#ask-billie-widget") do
      find("[data-abw-launcher]").click
      assert_text "not turned on for this BillieWeather environment yet"
      assert_selector "[data-abw-send]:disabled"
      assert_no_selector "[data-abw-send]:enabled"
    end
    light = page.evaluate_script("getComputedStyle(document.querySelector('#ask-billie-panel')).backgroundColor")
    page.execute_script("document.documentElement.setAttribute('data-theme', 'dark')")
    dark = page.evaluate_script("getComputedStyle(document.querySelector('#ask-billie-panel')).backgroundColor")
    # The panel is the raised surface of the shared tokens (docs/design/BRAND_SYSTEM.md): white, then charcoal #2D3035.
    assert_equal "rgb(255, 255, 255)", light
    assert_equal "rgb(45, 48, 53)", dark
  end

  test "the prompt and status are localized" do
    person = create(:onboarded_user, usage_region: "US", locale: "zh-CN")
    with_managed do
      login_as(person, scope: :user)
      visit finance_dashboard_path(locale: "zh-CN")
      within("#ask-billie-widget") do
        find("[data-abw-launcher]").click
        assert_text "允许问问 Billie 使用你的财务数据吗？"
        click_button "不使用财务数据，继续"
        assert_text "财务数据：不使用"
      end
    end
  end
end
