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
    post finance_assistant_messages_path, params: {question: question, page: "dashboard", financial_context: false}.merge(options), as: :json
  end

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

  test "the flag is off in production unless BILLIE_FEATURE_ASK_BILLIE_GLOBAL=1" do
    previous = ENV[Finance::AskBillieGlobal::FLAG]
    stub_method(Rails, :env, ActiveSupport::EnvironmentInquirer.new("production")) do
      ENV[Finance::AskBillieGlobal::FLAG] = nil
      refute Finance::AskBillieGlobal.enabled?
      ENV[Finance::AskBillieGlobal::FLAG] = "true"
      refute Finance::AskBillieGlobal.enabled?
      ENV[Finance::AskBillieGlobal::FLAG] = "1"
      assert Finance::AskBillieGlobal.enabled?
    end
  ensure
    ENV[Finance::AskBillieGlobal::FLAG] = previous
  end

  test "the widget is on signed-in finance pages with the page and record id, and not on public pages" do
    sign_in @user
    get edit_finance_transaction_path(@entry, locale: "en")
    assert_response :success
    assert_select "[data-ask-billie-widget][data-page='transactions'][data-record-id='#{@entry.id}']", 1
    assert_select "[data-ask-billie-widget] [data-abw-financial][role=switch]", 1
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
      ask!("How can I improve my business cash flow?", page: "transactions", record_id: @entry.id, financial_context: false)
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
    sign_in @user
    replies = [tool_call("read_1", "billie_financial_summary", {}), {role: "assistant", content: "You spent 5.00 USD."}]
    with_mock(replies) do
      ask!("What should I know about this transaction?", page: "transactions", record_id: @entry.id, financial_context: true)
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
    sign_in @user
    replies = [tool_call("read_1", "billie_financial_summary", {}), {role: "assistant", content: "Nothing found."}]
    with_mock(replies) do
      ask!("What should I know about this transaction?", page: "transactions", record_id: @others_entry.id, financial_context: true)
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
    sign_in @user
    replies = [tool_call("read_1", "billie_financial_summary", {}),
      tool_call("call_1", "billie_transactions_categorize", {query: "SYNTHETIC CAFE", category: "Food & dining"}),
      {role: "assistant", content: "Review this change."}]
    with_mock(replies) do
      ask!("Tidy my cafe purchase", page: "transactions", financial_context: true)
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
end
