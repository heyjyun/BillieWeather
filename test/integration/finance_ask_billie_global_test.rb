require "test_helper"
require "support/billie_method_stub"
require "support/managed_ai_helpers"

# The global Ask Billie panel (docs/architecture/ask-billie-global.md). Every provider response here
# is MOCKED: the S3 adapter's transport is replaced, so no request leaves the test process.
class FinanceAskBillieGlobalTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieMethodStub
  include ManagedAiHelpers

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US")
    @other = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US")
    statement = @user.finance_statements.create!(filename: "synthetic.csv", currency: "USD", sha256: "a" * 64, transaction_count: 1)
    @entry = @user.finance_transactions.create!(statement: statement, booked_on: Date.current, description: "SYNTHETIC CAFE", amount: "-5", category: "Uncategorized")
    others = @other.finance_statements.create!(filename: "other.csv", currency: "USD", sha256: "b" * 64, transaction_count: 1)
    @others_entry = @other.finance_transactions.create!(statement: others, booked_on: Date.current, description: "OTHER PERSON SHOP", amount: "-9", category: "Shopping")
    @bodies = []
  end

  # Mocked Gemini (OpenAI-compatible) adapter on the managed S3 tier. replies: assistant messages in order.
  def mocked_adapter(replies, stream_chunks: nil)
    adapter = Ai::Adapters::OpenaiChat.new(provider: "gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
      api_key: "synthetic", model: ManagedAiHelpers::MODELS["S3"], retries: 0)
    bodies = @bodies
    adapter.define_singleton_method(:perform) do |request, _uri, timeout:|
      bodies << JSON.parse(request.body)
      response = Net::HTTPOK.new("1.1", "200", "OK")
      body = JSON.generate(choices: [{message: replies.shift || raise("unexpected provider call"), finish_reason: "stop"}], usage: {prompt_tokens: 10, completion_tokens: 2})
      response.define_singleton_method(:body) { body }
      response
    end
    adapter.define_singleton_method(:perform_stream) do |request, _uri, timeout:, cancel:, on_delta:|
      bodies << JSON.parse(request.body)
      stream_chunks.each(&on_delta)
      Ai::Response.new(text: stream_chunks.join, input_tokens: 10, output_tokens: 3, model: ManagedAiHelpers::MODELS["S3"], provider: "gemini")
    end
    adapter
  end

  def tool_call(id, name, arguments)
    {role: "assistant", content: "", tool_calls: [{id: id, type: "function", function: {name: name, arguments: JSON.generate(arguments)}}]}
  end

  def with_mock(replies = [], stream_chunks: nil, &block)
    with_managed { stub_method(Ai::LayerConfig, :adapter, mocked_adapter(replies, stream_chunks: stream_chunks), &block) }
  end

  def ask!(question, **options)
    post finance_assistant_messages_path, params: {question: question, page: "dashboard"}.merge(options), as: :json
  end

  def allow_financial!(user = @user) = Finance::AskBilliePermission.update!(user, "allowed")

  def sent_text = JSON.generate(@bodies)

  test "every endpoint needs a signed-in person" do
    get finance_assistant_path, as: :json
    assert_response :unauthorized
    ask!("Hello")
    assert_response :unauthorized
    post finance_assistant_stream_path, params: {question: "Hello"}, as: :json
    assert_response :unauthorized
    delete finance_assistant_messages_path, as: :json
    assert_response :unauthorized
  end

  test "with the flag off there is no widget and every endpoint answers 404" do
    sign_in @user
    stub_method(Finance::AskBillieGlobal, :enabled?, false) do
      get finance_dashboard_path(locale: "en")
      assert_response :success
      assert_select "[data-ask-billie-widget]", 0
      get finance_assistant_path, as: :json
      assert_response :not_found
      ask!("Hello")
      assert_response :not_found
      post finance_assistant_stream_path, params: {question: "Hello"}, as: :json
      assert_response :not_found
      delete finance_assistant_messages_path, as: :json
      assert_response :not_found
    end
    assert_equal 0, Finance::AssistantMessage.count
  end

  test "Ask Billie is a standard feature in every environment; BILLIE_FEATURE_ASK_BILLIE_GLOBAL=0 is the kill switch" do
    previous = ENV[Finance::AskBillieGlobal::FLAG]
    %w[production development test].each do |environment|
      stub_method(Rails, :env, ActiveSupport::EnvironmentInquirer.new(environment)) do
        ENV[Finance::AskBillieGlobal::FLAG] = nil
        assert Finance::AskBillieGlobal.enabled?, environment
        ENV[Finance::AskBillieGlobal::FLAG] = "1"
        assert Finance::AskBillieGlobal.enabled?, environment
        ENV[Finance::AskBillieGlobal::FLAG] = "0"
        refute Finance::AskBillieGlobal.enabled?, environment
      end
    end
  ensure
    ENV[Finance::AskBillieGlobal::FLAG] = previous
  end

  test "the widget is on signed-in finance pages with the page and record id, and not on public pages" do
    sign_in @user
    get edit_finance_transaction_path(@entry, locale: "en")
    assert_response :success
    assert_select "[data-ask-billie-widget][data-page='transactions'][data-record-id='#{@entry.id}']", 1
    # No per-conversation checkbox: the one-time prompt and a non-interactive status replace it.
    assert_select "[data-ask-billie-widget] input[type=checkbox]", 0
    assert_select "[data-ask-billie-widget] [data-abw-consent] [data-abw-permission=allowed]", 1
    assert_select "[data-ask-billie-widget] [data-abw-consent] [data-abw-permission=denied]", 1
    assert_select "[data-ask-billie-widget] [data-abw-perm]", 1
    get billie_features_path(locale: "en")
    assert_select "[data-ask-billie-widget]", 0
  end

  test "show returns page suggestions and only the person's own history" do
    @user.finance_assistant_messages.create!(role: "user", content: "MINE: cash next month?", page: "forecast")
    @other.finance_assistant_messages.create!(role: "user", content: "THEIRS: private question", page: "forecast")
    sign_in @user
    with_mock do
      get finance_assistant_path(page: "forecast", locale: "en"), as: :json
    end
    assert_response :success
    data = response.parsed_body
    assert_equal ["MINE: cash next month?"], data["messages"].pluck("content")
    assert_equal "forecast", data.dig("context", "page")
    assert_includes data["suggestions"].pluck("text"), "Will my business run out of cash next month?"
    assert data["available"]

    get finance_assistant_path(page: "tax_preparation", locale: "en"), as: :json
    assert_includes response.parsed_body["suggestions"].pluck("text"), "Which expenses may be tax deductible?"
    get finance_assistant_path(page: "<script>", locale: "en"), as: :json
    assert_equal "other", response.parsed_body.dig("context", "page")
  end

  test "without financial-data permission no financial data, tools or page context reach the provider" do
    sign_in @user
    with_mock([{role: "assistant", content: "Keep a cash buffer of a few months of expenses."}]) do
      ask!("How can I improve my business cash flow?", page: "transactions", record_id: @entry.id)
    end
    assert_response :success
    assert_equal "Keep a cash buffer of a few months of expenses.", response.parsed_body["answer"]
    refute response.parsed_body["financial_context"]
    assert_equal 1, @bodies.size
    assert_nil @bodies.first["tools"]
    refute_includes sent_text, "SYNTHETIC CAFE"
    refute_includes sent_text, "page context"
    refute_includes sent_text, "Aggregate"
    assert_equal %w[user assistant], @user.finance_assistant_messages.chronological.pluck(:role)
    refute @user.finance_assistant_messages.first.financial_context
  end

  test "with permission the agent uses tools and the server-resolved page record" do
    allow_financial!
    sign_in @user
    replies = [tool_call("read_1", "billie_financial_summary", {}), {role: "assistant", content: "You spent 5.00 USD."}]
    with_mock(replies) do
      ask!("What should I know about this transaction?", page: "transactions", record_id: @entry.id)
    end
    assert_response :success
    data = response.parsed_body
    assert_equal "You spent 5.00 USD.", data["answer"]
    assert data["financial_context"]
    assert data.dig("context", "record")
    assert @bodies.first["tools"].present?
    assert_includes sent_text, "SYNTHETIC CAFE"
    assert @user.finance_assistant_messages.where(role: "user").first.financial_context
  end

  test "another person's record id resolves to no context" do
    allow_financial!
    sign_in @user
    replies = [tool_call("read_1", "billie_financial_summary", {}), {role: "assistant", content: "Nothing found."}]
    with_mock(replies) do
      ask!("What should I know about this transaction?", page: "transactions", record_id: @others_entry.id)
    end
    assert_response :success
    refute response.parsed_body.dig("context", "record")
    refute_includes sent_text, "OTHER PERSON SHOP"
    refute_includes sent_text, "\"type\":\"transaction\""
  end

  test "a person cannot read or delete someone else's conversation" do
    @other.finance_assistant_messages.create!(role: "user", content: "THEIRS", page: "dashboard")
    sign_in @user
    get finance_assistant_path, as: :json
    assert_empty response.parsed_body["messages"]
    delete finance_assistant_messages_path, as: :json
    assert_response :success
    assert_equal 0, response.parsed_body["deleted"]
    assert_equal 1, @other.finance_assistant_messages.count
  end

  test "deleting history removes every turn of the person" do
    @user.finance_assistant_messages.create!(role: "user", content: "One", page: "dashboard")
    @user.finance_assistant_messages.create!(role: "assistant", content: "Two", page: "dashboard")
    sign_in @user
    delete finance_assistant_messages_path, as: :json
    assert_response :success
    assert_equal 2, response.parsed_body["deleted"]
    assert_equal 0, @user.finance_assistant_messages.count
  end

  test "the floating assistant cannot propose or execute a ledger change" do
    allow_financial!
    sign_in @user
    replies = [tool_call("read_1", "billie_financial_summary", {}),
      tool_call("call_1", "billie_transactions_categorize", {query: "SYNTHETIC CAFE", category: "Food & dining"}),
      {role: "assistant", content: "Review this change."}]
    with_mock(replies) do
      ask!("Tidy my cafe purchase", page: "transactions")
    end
    assert_response :unprocessable_entity
    assert_equal "invalid_result", response.parsed_body["code"]
    assert_nil response.parsed_body["proposals"]
    refute_includes @bodies.first.fetch("tools").map { |tool| tool.dig("function", "name") }, "billie_transactions_categorize"
    assert_equal "Uncategorized", @entry.reload.category, "nothing changes until the person confirms"
  end

  test "the monthly token budget refuses the request before any provider call" do
    Ai::Preference.for(@user).update!(monthly_token_limit: 1)
    sign_in @user
    with_mock([]) { ask!("Will my business run out of cash next month?") }
    assert_response :too_many_requests
    assert_equal "limit_reached", response.parsed_body["code"]
    assert_empty @bodies
    assert_equal 0, @user.finance_assistant_messages.count
  end

  test "BillieWeather AI turned off in Privacy refuses with 403" do
    Ai::Preference.for(@user).update!(managed_ai_enabled: false)
    sign_in @user
    with_mock([]) { ask!("Hello") }
    assert_includes [403, 503], response.status
    assert_empty @bodies
  end

  test "questions with account numbers are refused before any provider call" do
    sign_in @user
    with_mock([]) { ask!("Is account 4111 1111 1111 1111 overdrawn?") }
    assert_response :unprocessable_entity
    assert_empty @bodies
  end

  test "a product guide question with financial access enabled sends no records or financial conversation" do
    sign_in @user
    allow_financial!
    @user.finance_assistant_messages.create!(role: "user", content: "PRIVATE PREVIOUS TURN", financial_context: true)
    with_mock([{role: "assistant", content: "Open Accounts to add an account."}]) do
      ask!("BillieWeather 能帮我做什么？")
    end
    assert_response :success
    assert_equal "Open Accounts to add an account.", response.parsed_body["answer"]
    refute response.parsed_body["financial_context"]
    assert_nil @bodies.first["tools"]
    refute_includes sent_text, "PRIVATE PREVIOUS TURN"
    refute_includes sent_text, @entry.description
    refute Finance::AskBillieGuide.product_question?("What can BillieWeather do? Show my balance.")
  end

  test "general answers stream as server-sent events from the mocked adapter" do
    sign_in @user
    with_mock([], stream_chunks: ["Keep ", "a cash ", "buffer."]) do
      post finance_assistant_stream_path, params: {question: "How can I improve my business cash flow?", page: "dashboard"}, as: :json
    end
    assert_response :success
    assert_equal "text/event-stream", response.media_type
    events = response.body.split("\n\n").map { |block| block.lines.find { |line| line.start_with?("event:") }&.split(":", 2)&.last&.strip }
    assert_equal %w[start delta delta delta done], events.compact
    assert_includes response.body, "\"text\":\"a cash \""
    done = JSON.parse(response.body.split("event: done\n").last.lines.first.delete_prefix("data: "))
    assert_equal "Keep a cash buffer.", done["answer"]
    assert_equal "Keep a cash buffer.", @user.finance_assistant_messages.where(role: "assistant").sole.content
  end

  test "a refused streamed question ends with an error event" do
    Ai::Preference.for(@user).update!(monthly_token_limit: 1)
    sign_in @user
    with_mock([], stream_chunks: []) do
      post finance_assistant_stream_path, params: {question: "Hello"}, as: :json
    end
    assert_includes response.body, "event: error"
    assert_includes response.body, "limit_reached"
  end

  test "general tax questions do not disclose the private tax profile" do
    Finance::Profile.find_or_create_by!(user: @user).update!(tax_country: "Canada")
    sign_in @user
    with_mock([{role: "assistant", content: "Commonly, business expenses..."}]) do
      ask!("Which expenses may be tax deductible?", locale: "en")
    end
    assert_response :success
    assert_includes response.parsed_body["disclaimer"], "jurisdiction"
    refute_includes sent_text, "Canada"
  end

  # --- Account-level financial-data permission (docs/architecture/ask-billie-global.md) ---

  test "a client-sent financial_context never turns financial data on without the account permission" do
    sign_in @user
    %w[not_configured denied].each do |state|
      Finance::AskBilliePermission.update!(@user, "denied") if state == "denied"
      @bodies.clear
      with_mock([{role: "assistant", content: "General answer."}]) do
        ask!("What should I know about this transaction?", page: "transactions", record_id: @entry.id, financial_context: true)
      end
      assert_response :success
      refute response.parsed_body["financial_context"], state
      assert_nil @bodies.first["tools"], state
      refute_includes sent_text, "SYNTHETIC CAFE", state
    end
  end

  test "show reports the permission state, and the first decision is stored for the account" do
    sign_in @user
    with_mock { get finance_assistant_path, as: :json }
    assert_equal "not_configured", response.parsed_body.dig("permission", "state")
    refute response.parsed_body["financial_access"]

    patch finance_assistant_permission_path, params: {state: "allowed"}, as: :json
    assert_response :success
    assert_equal "allowed", response.parsed_body.dig("permission", "state")
    assert_equal "allowed", @user.reload.ask_billie_financial_access
    assert @user.ask_billie_financial_access_at
    with_mock { get finance_assistant_path, as: :json }
    assert_equal "allowed", response.parsed_body.dig("permission", "state")
    assert response.parsed_body["financial_access"]

    patch finance_assistant_permission_path, params: {state: "maybe"}, as: :json
    assert_response :unprocessable_entity
    assert_equal "allowed", @user.reload.ask_billie_financial_access
    assert_equal "not_configured", Finance::AskBilliePermission.state(@other.reload), "another account is never changed"
  end

  test "a decision lets a person without the global AI consent use Ask Billie, and only Ask Billie" do
    newcomer = create(:onboarded_user, usage_region: "US")
    sign_in newcomer
    with_mock { get finance_assistant_path, as: :json }
    refute response.parsed_body["available"]
    assert_equal "permission_required", response.parsed_body["reason"]
    with_mock([]) { ask!("Hello") }
    assert_includes [403, 503], response.status
    assert_empty @bodies

    patch finance_assistant_permission_path, params: {state: "denied"}, as: :json
    with_mock([{role: "assistant", content: "Hi! Ask me about BillieWeather."}]) do
      get finance_assistant_path, as: :json
      assert response.parsed_body["available"]
      ask!("Hello")
    end
    assert_response :success
    assert_nil @bodies.first["tools"]
    with_managed do
      refute Ai::Router.available?(newcomer.reload, Ai::Tasks::CHAT), "other AI features still need the global consent"
    end
  end

  test "revoking stops financial reads from the next question and drops financial turns from the prompt" do
    allow_financial!
    sign_in @user
    replies = [tool_call("read_1", "billie_financial_summary", {}), {role: "assistant", content: "Willow-7 owes 890 USD."}]
    with_mock(replies) { ask!("Check invoice Willow-7", page: "transactions") }
    assert_response :success
    assert response.parsed_body["financial_context"]

    patch finance_assistant_permission_path(return_to: "settings"), params: {state: "denied"}
    assert_redirected_to finance_settings_category_path("privacy", anchor: "settings-ask-billie")
    assert_equal "denied", @user.reload.ask_billie_financial_access

    @bodies.clear
    with_mock([{role: "assistant", content: "Open Receivables to review invoices."}]) { ask!("What should I do next?") }
    assert_response :success
    refute response.parsed_body["financial_context"]
    assert_nil @bodies.first["tools"]
    refute_includes sent_text, "Willow-7"
    refute_includes sent_text, "890"
  end

  test "Settings › Privacy & Permissions shows and changes the Ask Billie permission" do
    sign_in @user
    get finance_settings_category_path("privacy", locale: "en")
    assert_response :success
    assert_select "#settings-ask-billie[data-ask-billie-permission=not_configured]", 1
    assert_select "#settings-ask-billie input[type=radio][name=state]", 2
    assert_select "#settings-ask-billie", text: /does not erase conversations that were already processed/
    allow_financial!
    get finance_settings_category_path("privacy", locale: "en")
    assert_select "#settings-ask-billie[data-ask-billie-permission=allowed] input[value=allowed][checked]", 1
  end

  test "an unavailable AI service is reported with an actionable reason and no answer is attempted" do
    sign_in @user
    get finance_assistant_path, as: :json
    refute response.parsed_body["available"]
    assert_equal "service_unavailable", response.parsed_body["reason"]

    Ai::Preference.for(@user).update!(managed_ai_enabled: false)
    with_mock { get finance_assistant_path, as: :json }
    assert_equal "ai_disabled", response.parsed_body["reason"]
  end
end
