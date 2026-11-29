require "test_helper"
require "support/community_support_helpers"
require_relative "../support/billie_method_stub"

# Settings → AI sections on the website, the apps' read-only AI status, and the admin catalog.
# Synthetic users only; provider calls are answered in-process and unstubbed network access fails.
class AiSettingsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include CommunitySupportHelpers
  include BillieMethodStub

  PASSWORD = "a-long-test-password-1"

  class Http
    attr_accessor :use_ssl, :open_timeout, :read_timeout, :write_timeout, :max_retries, :ipaddr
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
    @original_http_constructor = Net::HTTP.singleton_class.instance_method(:new)
    Net::HTTP.singleton_class.define_method(:new) { |*| raise "AiSettingsControllerTest: unstubbed network access" }
    @user = create(:onboarded_user, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
    @other = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
  end

  teardown do
    Net::HTTP.singleton_class.define_method(:new, @original_http_constructor)
  end

  def models_response
    response = Net::HTTPOK.new("1.1", "200", "OK")
    response.define_singleton_method(:body) { JSON.generate(data: [{id: "model-a"}, {id: "model-b"}]) }
    response
  end

  test "Settings lists BillieWeather AI first, every provider with an honest status, and all AI sections" do
    sign_in @user
    get finance_settings_path
    assert_response :success
    %w[ai-accounts ai-preferences ai-usage ai-privacy ai-capabilities].each { |id| assert_select "#settings-#{id}", 1 }
    providers = css_select("[data-ai-providers] > li[data-ai-provider]").map { |node| node["data-ai-provider"] }
    assert_equal "billieweather", providers.first
    assert_equal %w[billieweather chatgpt claude codex openai anthropic gemini deepseek openrouter openai_compatible ollama lmstudio llamacpp local_compatible openclaw], providers
    %w[chatgpt claude codex].each do |key|
      assert_select "[data-ai-provider=#{key}] .bw-badge", text: "Not available"
      assert_select "[data-ai-provider=#{key}] form", 0
    end
    assert_select "[data-ai-provider=openclaw] .bw-badge", text: "Experimental"
    assert_select "[data-ai-provider=openai] form input[type=password][name='ai_connection[secret]']"
    assert_select "#settings-ai-capabilities [data-ai-capability]", Ai::Tools::CAPABILITIES.size
  end

  test "connecting stores an encrypted key, tests it with a model list, and never shows it again" do
    sign_in @user
    http = Http.new(models_response)
    stub_method(Net::HTTP, :new, http) do
      post finance_ai_settings_connections_path, params: {ai_connection: {provider: "openrouter", model: "model-a", secret: "sk-or-synthetic-secret-123", consent: "1"}}
    end
    assert_redirected_to finance_settings_path(anchor: "settings-ai-accounts")
    connection = @user.ai_connections.sole
    assert_equal ["active", %w[model-a model-b]], [connection.status, connection.capabilities["models"]]
    assert connection.consented?
    assert_equal "/api/v1/models", http.requests.sole.path
    assert_equal "Bearer sk-or-synthetic-secret-123", http.requests.sole["Authorization"]
    get finance_settings_path
    refute_includes response.body, "sk-or-synthetic-secret-123"
    assert_select "[data-ai-connection='#{connection.id}'] .bw-badge", text: "Connected"
  end

  test "unauthorized sign-ins and private endpoints are refused" do
    sign_in @user
    post finance_ai_settings_connections_path, params: {ai_connection: {provider: "claude", model: "x"}}
    assert_empty @user.ai_connections
    stub_method(Ai::EndpointGuard, :private_allowed?, false) do
      post finance_ai_settings_connections_path, params: {ai_connection: {provider: "openai_compatible", model: "x", secret: "k", base_url: "https://10.1.2.3/v1"}}
    end
    assert_empty @user.ai_connections
  end

  test "people can only see and manage their own connections" do
    theirs = @other.ai_connections.create!(provider: "openai", model: "m", secret: "sk-other-person-secret", status: "active")
    sign_in @user
    get finance_settings_path
    post finance_ai_settings_revoke_connection_path(theirs)
    assert_response :not_found
    delete finance_ai_settings_connection_path(theirs)
    assert_response :not_found
    patch finance_ai_settings_preferences_path, params: {ai_preference: {default_target: theirs.id.to_s, fallbacks: [theirs.id.to_s]}}
    preference = Ai::Preference.find_by(user: @user)
    assert_nil preference.default_connection_id
    assert_empty preference.fallbacks
    assert_equal "sk-other-person-secret", theirs.reload.api_key
    get finance_settings_path
    refute_includes response.body, "sk-other-person-secret"
  end

  test "preferences, privacy switches, revocation and removal" do
    mine = @user.ai_connections.create!(provider: "openai", model: "m", secret: "sk-mine-0000000001", status: "active", data_sharing_consented_at: Time.current)
    sign_in @user
    patch finance_ai_settings_preferences_path, params: {ai_preference: {default_target: mine.id.to_s, default_model: "m2", task_overrides: {"categorize" => "managed"},
      fallbacks: ["", "managed"], monthly_token_limit: "5000", monthly_spend_limit: "2.50", automatic_selection: "1"}}
    preference = Ai::Preference.find_by!(user: @user)
    assert_equal [mine.id, "m2", {"categorize" => "managed"}, ["managed"], 5000, 2_500_000, true],
      [preference.default_connection_id, preference.default_model, preference.task_overrides, preference.fallbacks, preference.monthly_token_limit, preference.monthly_spend_limit_micros, preference.automatic_selection]
    patch finance_ai_settings_preferences_path, params: {ai_preference: {section: "privacy", local_only: "1", allow_cloud: "0", managed_ai_enabled: "0"}}
    assert_equal [true, false, false], preference.reload.values_at(:local_only, :allow_cloud, :managed_ai_enabled)
    assert_equal mine.id, preference.default_connection_id, "the privacy form leaves routing alone"

    post finance_ai_settings_revoke_connection_path(mine)
    assert_nil mine.reload.api_key
    assert mine.revoked?
    delete finance_ai_settings_connection_path(mine)
    assert_equal 0, Ai::Connection.where(user: @user).count
    assert_nil preference.reload.default_connection_id
    assert_empty preference.fallbacks - ["managed"]
    assert_equal Ai::Preference::DISABLED, preference.target_for("chat")
    assert_empty Ai::Router.candidates(@user, "chat")
    assert_equal Ai::Preference::MANAGED, preference.target_for("categorize")
  end

  test "changing the endpoint never forwards a previously saved credential" do
    connection = @user.ai_connections.create!(provider: "openai_compatible", model: "m", secret: "old-key",
      status: "active", base_url: "https://93.184.216.34/v1", data_sharing_consented_at: Time.current)
    sign_in @user
    get finance_settings_path
    patch finance_ai_settings_connection_path(connection), params: {ai_connection: {base_url: "https://93.184.216.35/v1"}}
    assert_redirected_to finance_settings_path(anchor: "settings-ai-accounts")
    assert_equal ["https://93.184.216.34/v1", "old-key", "active"], connection.reload.values_at(:base_url, :secret, :status)
  end

  test "an optional local key stays bound to the approved endpoint" do
    connection = @user.ai_connections.create!(provider: "ollama", model: "m", secret: "old-local-key", status: "active")
    sign_in @user
    get finance_settings_path
    patch finance_ai_settings_connection_path(connection), params: {ai_connection: {base_url: "http://127.0.0.1:19000/v1"}}
    assert_redirected_to finance_settings_path(anchor: "settings-ai-accounts")
    assert_nil connection.reload.base_url
  end

  test "discovery rejects a missing model and disables an obsolete built-in override" do
    connection = @user.ai_connections.create!(provider: "openai", model: "missing-model", secret: "test", status: "active")
    sign_in @user
    get finance_settings_path
    stub_method(Net::HTTP, :new, Http.new(models_response)) do
      post finance_ai_settings_verify_connection_path(connection)
    end
    assert_equal "error", connection.reload.status
    connection.update_columns(base_url: "https://example.org/v1", status: "active")
    post finance_ai_settings_verify_connection_path(connection)
    assert_redirected_to finance_settings_path(anchor: "settings-ai-accounts")
    assert_equal "error", connection.reload.status
  end

  test "subscribing never charges while no billing provider is active" do
    Ai::Plan.ensure_defaults!
    Ai::Plan.find_by!(key: "ai_plus").update!(active: true, price_cents: 999)
    sign_in @user
    post finance_ai_settings_subscribe_path(plan: "ai_plus")
    assert_redirected_to finance_settings_path(anchor: "settings-ai-usage")
    assert_equal I18n.t("billie.ai.errors.billing_unavailable"), flash[:alert]
    assert_nil Ai::Subscription.find_by(user: @user)
  end

  test "the apps get AI status without any credential" do
    @user.ai_connections.create!(provider: "openai", model: "m", secret: "sk-app-hidden-0000001", status: "active")
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    auth = {"Authorization" => "Bearer #{response.parsed_body["token"]}"}
    get "/api/client/v1/ai", headers: auth
    assert_response :success
    body = response.parsed_body
    refute_includes response.body, "sk-app-hidden"
    assert_equal "billieweather", body["providers"].first["key"]
    assert_equal false, body["managed"]["billing_enabled"]
    assert_equal [true], body["connections"].map { |connection| connection["has_secret"] }
    assert_equal "unavailable", body["providers"].find { |provider| provider["key"] == "claude" }["availability"]
    get "/api/client/v1/ai"
    assert_response :unauthorized
  end

  test "native Ask Billie pins consent and uses only the current user's read tools" do
    connection = @user.ai_connections.create!(provider: "openrouter", model: "test", secret: "synthetic", status: "active", data_sharing_consented_at: Time.current)
    @user.create_ai_preference!(default_connection_id: connection.id)
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    auth = {"Authorization" => "Bearer #{response.parsed_body.fetch("token")}"}
    get "/api/client/v1/ai", headers: auth
    route_key = response.parsed_body.fetch("conversation").fetch("route_key")
    question = {consent: true, route_key: route_key, messages: [{role: "user", content: "Check pending drafts"}]}
    post "/api/client/v1/ai/ask", params: question, as: :json
    assert_response :unauthorized
    post "/api/client/v1/ai/ask", params: question.merge(consent: false), headers: auth, as: :json
    assert_response :unprocessable_entity
    post "/api/client/v1/ai/ask", params: question.merge(route_key: "stale"), headers: auth, as: :json
    assert_response :conflict
    @other.finance_statement_drafts.create!(filename: "synthetic.pdf", sha256: "a" * 64, currency: "USD",
      rows: [{"description" => "Private", "booked_on" => Date.current.iso8601, "amount" => "-1.00"}], expires_at: 10.minutes.from_now)
    messages = [{content: "", tool_calls: [{id: "q1", type: "function", function: {name: "billie_inbox", arguments: "{}"}}]},
      {content: "No pending reviews."}]
    http = Http.new(nil)
    http.define_singleton_method(:request) do |request|
      @requests << request
      json = {choices: [{message: messages.shift, finish_reason: "stop"}], usage: {prompt_tokens: 4, completion_tokens: 2}}
      Net::HTTPOK.new("1.1", "200", "OK").tap { |r| r.define_singleton_method(:body) { json.to_json } }
    end
    stub_method(Net::HTTP, :new, http) { post "/api/client/v1/ai/ask", params: question, headers: auth, as: :json }
    assert_response :success
    assert_equal ["No pending reviews.", []], response.parsed_body.values_at("answer", "proposals")
    assert_equal 12, response.parsed_body.dig("usage", "tokens")
    tools = JSON.parse(http.requests.first.body).fetch("tools").map { |tool| tool.dig("function", "name") }
    assert_includes tools, "billie_inbox"
    refute_includes tools, "billie_transactions_categorize"
    data = JSON.parse(JSON.parse(http.requests.last.body).fetch("messages").last.fetch("content"))
    assert_equal 0, data.dig("data", "statement_drafts")
    assert_equal 0, @other.ai_usage_events.count
    connection.update!(status: "revoked")
    post "/api/client/v1/ai/ask", params: question, headers: auth, as: :json
    assert_response :conflict
  end

  test "only operators reach the AI admin, and plan changes apply without a client update" do
    admin = create(:onboarded_user, usage_region: "US")
    sign_in @user
    get admin_ai_catalog_path
    assert_response :not_found
    with_env("BILLIE_ADMIN_OWNER_IDS" => admin.finance_owner_uid) do
      sign_in admin
      get admin_ai_catalog_path
      assert_response :success
      patch admin_ai_plan_path("free"), params: {plan: {monthly_token_allowance: "1000", allowed_models: "small, big", routing: "categorize=small\nbogus=x"}}
      plan = Ai::Plan.free
      assert_equal [1000, %w[small big], {"categorize" => "small"}], [plan.monthly_token_allowance, plan.allowed_models, plan.routing]
      post admin_ai_prices_path, params: {price: {provider: "openai", model: "small", input_micros_per_mtok: "150000", output_micros_per_mtok: "600000", managed: "1"}}
      assert Ai::ModelPrice.find_by!(provider: "openai", model: "small").managed
      post admin_ai_grant_path, params: {user_id: @user.id, plan_key: "ai_pro"}
      assert_equal ["ai_pro", "manual"], Ai::Subscription.find_by!(user: @user).values_at(:plan_key, :billing_provider)
    end
  end

  test "Ask Billie with tools: proposals change nothing until confirmed through the command executor" do
    statement = Finance::Statement.create!(user: @user, filename: "s.csv", currency: "USD", sha256: "e" * 64, transaction_count: 1)
    row = Finance::Transaction.create!(user: @user, statement: statement, booked_on: Date.current, description: "SYNTHETIC CAFE", amount: "-5.00", category: "Uncategorized")
    connection = @user.ai_connections.create!(provider: "openrouter", model: "m", secret: "sk-agent-0000000001", status: "active", data_sharing_consented_at: Time.current)
    Ai::Preference.create!(user: @user, default_connection_id: connection.id)
    answers = [
      {choices: [{message: {role: "assistant", content: "", tool_calls: [{id: "c1", type: "function", function: {name: "billie_transactions_categorize", arguments: JSON.generate(query: "SYNTHETIC CAFE", category: "Food & dining")}}]}}]},
      {choices: [{message: {role: "assistant", content: "I proposed a change for you to confirm."}}]}
    ].map do |body|
      response = Net::HTTPOK.new("1.1", "200", "OK")
      response.define_singleton_method(:body) { JSON.generate(body) }
      response
    end
    http = Http.new(nil)
    http.define_singleton_method(:request) { |request| (@requests << request) && answers.shift }
    sign_in @user
    get finance_insights_path
    post agent_finance_insights_path, params: {messages: [{role: "user", content: "Tidy my cafe purchase"}]}, as: :json
    assert_response :unprocessable_entity, "consent is required"
    stub_method(Net::HTTP, :new, http) do
      post agent_finance_insights_path, params: {consent: "1", messages: [{role: "user", content: "Tidy my cafe purchase"}]}, as: :json
    end
    assert_response :success
    proposal = response.parsed_body["proposals"].sole
    assert_equal "transactions.categorize", proposal["action"]
    assert_equal "Uncategorized", row.reload.category
    post finance_command_execute_path, params: {protocol: "nlae/1", plan: proposal["plan"], idempotencyKey: "agent-confirm-0001", confirmation: {confirmed: true}}, as: :json
    assert_equal "succeeded", response.parsed_body["status"]
    assert_equal "Food & dining", row.reload.category
    assert_equal %w[ok ok], @user.ai_usage_events.where(task: "agent").pluck(:status)
  end
end
