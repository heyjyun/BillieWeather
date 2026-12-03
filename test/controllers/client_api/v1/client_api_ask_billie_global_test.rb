require "test_helper"
require "support/billie_method_stub"
require "support/managed_ai_helpers"

# Desktop parity for Ask Billie (docs/architecture/ask-billie-global.md "Native apps"): the apps' read-only
# /api/client/v1/ai/ask gets the same tax and receivables guidance, notice texts and disclaimer, and
# GET /api/client/v1/ai lists suggested questions, only while the feature flag is on. Provider replies are MOCKED.
class ClientApiAskBillieGlobalTest < ActionDispatch::IntegrationTest
  include BillieMethodStub
  include ManagedAiHelpers

  PASSWORD = "a-long-test-password-1"

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
    Finance::Profile.find_or_create_by!(user_id: @user.id).update!(currency: "USD", tax_country: "Canada")
    @bodies = []
  end

  def auth
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    {"Authorization" => "Bearer #{response.parsed_body.fetch("token")}"}
  end

  def mocked(replies)
    adapter = Ai::Adapters::OpenaiChat.new(provider: "gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
      api_key: "synthetic", model: ManagedAiHelpers::MODELS["S3"], retries: 0)
    bodies = @bodies
    adapter.define_singleton_method(:perform) do |request, _uri, timeout:|
      bodies << JSON.parse(request.body)
      response = Net::HTTPOK.new("1.1", "200", "OK")
      body = JSON.generate(choices: [{message: replies.shift || raise("unexpected provider call"), finish_reason: "stop"}], usage: {prompt_tokens: 4, completion_tokens: 2})
      response.define_singleton_method(:body) { body }
      response
    end
    adapter
  end

  test "an authenticated streaming preference turn ends with a versioned answer and no commercial calls" do
    headers = auth
    with_managed do
      get "/api/client/v1/ai", headers: headers
      route_key = response.parsed_body.dig("conversation", "route_key")
      post "/api/client/v1/ai/ask", params: {consent: true, route_key: route_key, messages: [{role: "user", content: "Always keep replies brief"}]},
        headers: headers.merge("Accept" => "text/event-stream"), as: :json
    end
    assert_response :success
    assert_equal "text/event-stream", response.media_type
    assert_includes response.body, "event: delta"
    assert_includes response.body, "event: done"
    assert_includes response.body, "billie-response/1"
    assert_empty @bodies
  end

  def ask_tax_question(headers)
    replies = [{role: "assistant", content: "", tool_calls: [{id: "r1", type: "function", function: {name: "billie_financial_summary", arguments: "{}"}}]},
      {role: "assistant", content: "Commonly deductible: business supplies."}]
    stub_method(Ai::LayerConfig, :adapter, mocked(replies)) do
      get "/api/client/v1/ai", headers: headers
      route_key = response.parsed_body.dig("conversation", "route_key")
      post "/api/client/v1/ai/ask", params: {consent: true, route_key: route_key, messages: [{role: "user", content: "Which expenses may be tax deductible?"}]},
        headers: headers, as: :json
    end
  end

  test "the apps get suggested questions, the tax disclaimer and jurisdiction guidance while the flag is on" do
    Finance::AskBilliePermission.update!(@user, "allowed")
    headers = auth
    with_managed { ask_tax_question(headers) }
    assert_response :success
    assert_equal "Commonly deductible: business supplies.", response.parsed_body["answer"]
    assert_includes response.parsed_body["disclaimer"], "Canada"
    assert_equal [], response.parsed_body["notice_texts"]
    assert_includes @bodies.first.dig("messages", 0, "content"), "assume the jurisdiction Canada"
    with_managed { get "/api/client/v1/ai", headers: headers }
    assert_includes response.parsed_body["suggestions"], "Which expenses may be tax deductible?"
  end

  test "with the flag off the apps' Ask Billie is unchanged" do
    headers = auth
    stub_method(Finance::AskBillieGlobal, :enabled?, false) { with_managed { ask_tax_question(headers) } }
    assert_response :success
    refute response.parsed_body.key?("disclaimer")
    refute response.parsed_body.key?("notice_texts")
    refute_includes JSON.generate(@bodies), "assume the jurisdiction"
    stub_method(Finance::AskBillieGlobal, :enabled?, false) { with_managed { get "/api/client/v1/ai", headers: headers } }
    refute response.parsed_body.key?("suggestions")
  end

  test "receivables notices become localized texts" do
    assert_equal ["Collection probabilities are uncalibrated estimates, not guarantees."],
      I18n.with_locale(:en) { Finance::AskBillieGlobal.notice_texts(%w[receivables_uncalibrated unknown_key]) }
  end

  # --- Account-level financial-data permission, shared with the website ---

  def ask_general(headers, question = "How do I import a statement?")
    stub_method(Ai::LayerConfig, :adapter, mocked([{role: "assistant", content: "Open Add & Sync."}])) do
      get "/api/client/v1/ai", headers: headers
      route_key = response.parsed_body.dig("conversation", "route_key")
      messages = [{role: "user", content: "Earlier question"}, {role: "assistant", content: "Earlier answer"}, {role: "user", content: question}]
      post "/api/client/v1/ai/ask", params: {consent: true, route_key: route_key, messages: messages}, headers: headers, as: :json
    end
  end

  test "the apps read and change the same account permission as the website" do
    headers = auth
    with_managed { get "/api/client/v1/ai", headers: headers }
    assert_equal "not_configured", response.parsed_body.dig("ask_billie", "permission", "state")
    patch "/api/client/v1/ai/ask_billie_permission", params: {state: "denied"}, headers: headers, as: :json
    assert_response :success
    assert_equal "denied", response.parsed_body.dig("ask_billie", "permission", "state")
    assert_equal "denied", @user.reload.ask_billie_financial_access
    patch "/api/client/v1/ai/ask_billie_permission", params: {state: "sure"}, headers: headers, as: :json
    assert_response :unprocessable_entity
    patch "/api/client/v1/ai/ask_billie_permission", params: {state: "allowed"}
    assert_response :unauthorized
    assert_equal "denied", @user.reload.ask_billie_financial_access
  end

  test "native product help stays tool-free inside a financial conversation" do
    Finance::AskBilliePermission.update!(@user, "allowed")
    headers = auth
    with_managed { ask_general(headers, "What can BillieWeather do?") }
    assert_response :success
    assert_equal "Open Add & Sync.", response.parsed_body["answer"]
    assert_equal false, response.parsed_body["financial_context"]
    assert_nil @bodies.first["tools"]
    refute_includes JSON.generate(@bodies), "Earlier question"
  end

  test "without the permission the server answers in general mode: no tools and no records, whatever the app sends" do
    Finance::AskBilliePermission.update!(@user, "denied")
    headers = auth
    with_managed { ask_general(headers) }
    assert_response :success
    assert_equal "Open Add & Sync.", response.parsed_body["answer"]
    assert_equal false, response.parsed_body["financial_context"]
    assert_nil @bodies.first["tools"]
    refute_includes JSON.generate(@bodies), "Canada", "no tax profile in general mode"
    assert_includes JSON.generate(@bodies), "Earlier question"
  end

  test "an account without any decision or global consent is asked to decide first" do
    newcomer = create(:onboarded_user, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
    @user = newcomer
    headers = auth
    with_managed do
      get "/api/client/v1/ai", headers: headers
      assert_equal "permission_required", response.parsed_body.dig("ask_billie", "reason")
      assert_nil response.parsed_body["conversation"]
      post "/api/client/v1/ai/ask", params: {consent: true, route_key: "a" * 64, messages: [{role: "user", content: "Hi"}]}, headers: headers, as: :json
    end
    assert_response :forbidden
    assert_equal "permission_required", response.parsed_body["error"]
    assert_empty @bodies
  end

  test "revoking in another client applies to the very next app question" do
    Finance::AskBilliePermission.update!(@user, "allowed")
    headers = auth
    with_managed { get "/api/client/v1/ai", headers: headers }
    assert response.parsed_body.dig("ask_billie", "financial_access")
    Finance::AskBilliePermission.update!(@user, "denied")
    with_managed { ask_general(headers) }
    assert_response :success
    assert_nil @bodies.first["tools"]
  end
end
