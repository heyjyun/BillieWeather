require "test_helper"
require "support/community_support_helpers"
require_relative "../support/billie_method_stub"
require_relative "../support/managed_ai_helpers"

# BillieWeather AI on the website and for the apps, with no AI Connections anywhere public
# (docs/architecture/ai-architecture-v2.md §2–§4), and the admin catalog. Synthetic users only;
# provider calls are answered in-process and unstubbed network access fails.
class AiSettingsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include CommunitySupportHelpers
  include BillieMethodStub
  include ManagedAiHelpers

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
    @user = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
    @other = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
  end

  teardown do
    Net::HTTP.singleton_class.define_method(:new, @original_http_constructor)
  end

  # Names of the retired website AI Connections and of the developer-only providers, in every language.
  RETIRED = ["AI Connections", "AI 连接", "AI 連線", "AI 接続", "AI 연결", "Conexiones de IA", "Connected AI Accounts", "AI Provider Preferences",
    "ai-connections", "ai_connection", "data-ai-provider", "data-optional-feature", "Ollama", "LM Studio", "OpenClaw", "Claude Code", "Codex",
    "Local CLI", "API key", "Fallback providers"].freeze

  def json_answer(body)
    Net::HTTPOK.new("1.1", "200", "OK").tap { |response| response.define_singleton_method(:body) { JSON.generate(body) } }
  end

  def chat_answer(content, calls: nil)
    message = {role: "assistant", content: content}
    message[:tool_calls] = calls if calls
    json_answer(choices: [{message: message, finish_reason: "stop"}], usage: {prompt_tokens: 4, completion_tokens: 2})
  end

  def app_auth(user = @user)
    post "/api/client/v1/session", params: {email: user.email, password: PASSWORD}, as: :json
    {"Authorization" => "Bearer #{response.parsed_body.fetch("token")}"}
  end

  # A person who used the retired website AI Connections: an active, consented own connection, the
  # switch on, and every routing choice pointing at it.
  def legacy_connection(user = @user)
    connection = user.ai_connections.create!(provider: "openai", model: "own-model", secret: "sk-legacy-own-0000001", status: "active", data_sharing_consented_at: Time.current)
    Ai::Preference.create!(user: user, default_connection_id: connection.id, task_overrides: {"chat" => connection.id.to_s, "agent" => connection.id.to_s},
      fallbacks: [connection.id.to_s], custom_connections_enabled: true, custom_connections_revision: 1)
    connection
  end

  test "the website has no AI Connections: its URLs are gone and no page names it, even for a former user" do
    connection = legacy_connection
    sign_in @user
    ["/app/ai-connections", "/app/settings/ai/connections", "/app/settings/ai/features"].each do |path|
      get path
      assert_response :not_found, path
    end
    [[:patch, "/app/settings/ai/features"], [:post, "/app/settings/ai/connections"], [:patch, "/app/settings/ai/connections/#{connection.id}"],
      [:delete, "/app/settings/ai/connections/#{connection.id}"], [:post, "/app/settings/ai/connections/#{connection.id}/verify"],
      [:post, "/app/settings/ai/connections/#{connection.id}/revoke"]].each do |verb, path|
      public_send(verb, path, params: {enabled: "1", expected_revision: "1", ai_connection: {provider: "openrouter", model: "m", secret: "sk-not-stored"}})
      assert_response :not_found, "#{verb} #{path}"
    end
    # The retired provider-routing form (no section) is refused too.
    sign_in @user
    patch finance_ai_settings_preferences_path, params: {ai_preference: {default_target: connection.id.to_s, fallbacks: ["managed"], automatic_selection: "1"}}
    assert_response :not_found
    assert_equal [1, "sk-legacy-own-0000001"], [@user.ai_connections.count, connection.reload.api_key], "legacy rows are kept, never changed"

    %w[en zh-CN ja].each do |locale|
      @user.update_column(:locale, locale)
      pages = Finance::SettingsRegistry::CATEGORY_IDS.map { |category| finance_settings_category_path(category) } + [finance_dashboard_path, finance_insights_path, finance_feature_library_path]
      pages.each do |page|
        get page
        assert_response :success, page
        RETIRED.each { |text| refute_includes response.body, text, "#{locale} #{page}" }
        assert_select "#module-nav a[href*='ai']", 0
      end
    end
    get finance_settings_category_path("features")
    assert_select "#settings-official-ai[data-official-ai]"
    assert_select "#settings-optional-features", 0
    assert_select "#settings-ai-usage [data-ai-plans]"
    get finance_settings_path(anchor: "settings-ai-accounts")
    assert_equal "/app/settings/features", JSON.parse(css_select("#settings-tabs").first["data-legacy-anchors"]).fetch("settings-ai-accounts")
  end

  test "a legacy preference requires explicit opt-in and consent can be revoked" do
    visitor = create(:onboarded_user)
    pref = Ai::Preference.create!(user: visitor, managed_ai_enabled: true)
    refute pref.managed_ai_allowed?
    sign_in visitor
    patch finance_ai_settings_preferences_path, params: {ai_preference: {section: "privacy", managed_ai_enabled: "1"}}
    assert_predicate visitor.reload.managed_ai_consented_at, :present?
    assert Ai::Preference.for(visitor).managed_ai_allowed?
    patch finance_ai_settings_preferences_path, params: {ai_preference: {section: "privacy", managed_ai_enabled: "0"}}
    assert_nil visitor.reload.managed_ai_consented_at
    refute Ai::Preference.for(visitor).managed_ai_allowed?
  end

  test "BillieWeather AI settings stay: permissions, limits, scheduled review, plan and language" do
    Ai::Preference.create!(user: @user, local_only: true, allow_cloud: false)
    sign_in @user
    get finance_settings_category_path("privacy")
    %w[ai-privacy ai-capabilities].each { |id| assert_select "#settings-#{id}", 1 }
    assert_select "#settings-ai-capabilities [data-ai-capability]", Ai::Tools::CAPABILITIES.size
    assert_select "#ai-managed-enabled[checked]", 0, "the retired local-only switch shows BillieWeather AI as not allowed"
    assert_select "#ai-local-only", 0
    assert_select "#ai-allow-cloud", 0

    patch finance_ai_settings_preferences_path, params: {ai_preference: {section: "privacy", managed_ai_enabled: "1", agent_read_only: "1", default_target: "disabled", local_only: "1"}}
    assert_redirected_to finance_settings_category_path("privacy", anchor: "settings-ai-privacy")
    preference = Ai::Preference.find_by!(user: @user)
    assert_equal [true, false, true, true], preference.values_at(:managed_ai_enabled, :local_only, :allow_cloud, :agent_read_only), "allowing BillieWeather AI clears the retired switches"
    assert preference.managed_ai_allowed?

    patch finance_ai_settings_preferences_path, params: {ai_preference: {section: "official", monthly_token_limit: "900", monthly_spend_limit: "2.50", review_cadence: "weekly", default_target: "disabled"}}
    assert_redirected_to finance_settings_category_path("features", anchor: "settings-official-ai")
    preference.reload
    assert_equal [900, 2_500_000, "weekly", {}], [preference.monthly_token_limit, preference.monthly_spend_limit_micros, preference.review_cadence, preference.task_overrides]

    patch finance_ai_settings_language_path, params: {response_locale: "ja"}
    assert_equal "ja", preference.reload.response_locale

    patch finance_ai_settings_preferences_path, params: {ai_preference: {section: "privacy", managed_ai_enabled: "0"}}
    refute Ai::Router.available?(@user, Ai::Tasks::CHAT), "the person can still turn BillieWeather AI off"
  end

  test "subscribing never charges while no billing provider is active" do
    Ai::Plan.ensure_defaults!
    Ai::Plan.find_by!(key: "ai_plus").update!(active: true, price_cents: 999)
    sign_in @user
    post finance_ai_settings_subscribe_path(plan: "ai_plus")
    assert_redirected_to finance_settings_category_path("features", anchor: "settings-ai-usage")
    assert_equal I18n.t("billie.ai.errors.billing_unavailable"), flash[:alert]
    assert_nil Ai::Subscription.find_by(user: @user)
  end

  test "the apps get BillieWeather AI status without providers, connections, switches or credentials" do
    legacy_connection
    auth = app_auth
    with_managed do
      get "/api/client/v1/ai", headers: auth
    end
    assert_response :success
    body = response.parsed_body
    %w[sk-legacy-own managed-secret anthropic-managed-secret own-model].each { |secret| refute_includes response.body, secret }
    assert_equal [[], []], body.values_at("providers", "connections"), "kept empty for older app builds"
    refute body.key?("features")
    assert_equal ["BillieWeather AI", true, "free", false], body["managed"].values_at("name", "configured", "plan", "billing_enabled")
    assert_equal "BillieWeather AI (Google Gemini)", body.dig("conversation", "provider")
    assert_match(/\A[a-f0-9]{64}\z/, body.dig("conversation", "route_key"))
    assert_equal({"managed_ai_enabled" => true, "agent_read_only" => false, "monthly_token_limit" => nil, "monthly_spend_limit_micros" => nil,
      "response_locale" => nil, "local_only" => false, "allow_cloud" => true}, body["preferences"])
    %w[default_target task_overrides fallbacks automatic_selection].each { |key| refute body["preferences"].key?(key), key }
    get "/api/client/v1/ai"
    assert_response :unauthorized
  end

  test "the apps cannot read or change an AI Connections switch; the AI response language stays" do
    auth = app_auth
    patch "/api/client/v1/ai/features", params: {enabled: true, expected_revision: 0}, headers: auth, as: :json
    assert_response :not_found
    assert_nil Ai::Preference.find_by(user: @user)&.custom_connections_enabled

    patch "/api/client/v1/ai/language", params: {response_locale: "ja"}, headers: auth, as: :json
    assert_equal "ja", response.parsed_body["response_locale"]
    patch "/api/client/v1/ai/language", params: {response_locale: "xx"}, headers: auth, as: :json
    assert_response :unprocessable_entity
    patch "/api/client/v1/ai/language", params: {response_locale: nil}, headers: auth, as: :json
    assert_nil Ai::Preference.for(@user).response_locale
  end

  test "a language link from another site or a prefetch does not change the account language" do
    sign_in @user
    @user.update_column(:locale, "en")
    get finance_dashboard_path(locale: "ja"), headers: {"Sec-Fetch-Site" => "cross-site"}
    assert_equal "en", @user.reload.locale
    get finance_dashboard_path(locale: "ja"), headers: {"Sec-Purpose" => "prefetch"}
    assert_equal "en", @user.reload.locale
    get finance_dashboard_path(locale: "ja"), headers: {"Sec-Fetch-Site" => "same-origin"}
    assert_equal "ja", @user.reload.locale
  end

  test "native Ask Billie pins consent and the managed route, ignores an own connection, and uses only the current user's read tools" do
    # Reading records needs Ask Billie's account-level financial-data permission (Finance::AskBilliePermission).
    Finance::AskBilliePermission.update!(@user, "allowed")
    connection = legacy_connection
    auth = app_auth
    with_managed do
      get "/api/client/v1/ai", headers: auth
      assert_equal "BillieWeather AI (Google Gemini)", response.parsed_body.dig("conversation", "provider")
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
      answers = [chat_answer("", calls: [{id: "q1", type: "function", function: {name: "billie_inbox", arguments: "{}"}}]), chat_answer("No pending reviews.")]
      http = Http.new(nil)
      http.define_singleton_method(:request) { |request| (@requests << request) && answers.shift }
      stub_method(Net::HTTP, :new, http) { post "/api/client/v1/ai/ask", params: question, headers: auth, as: :json }
      assert_response :success
      assert_equal ["No pending reviews.", [], "BillieWeather AI (Google Gemini)"], response.parsed_body.values_at("answer", "proposals", "provider")
      assert_equal 12, response.parsed_body.dig("usage", "tokens")
      assert http.requests.all? { |sent| sent.uri.host == "generativelanguage.googleapis.com" && sent["Authorization"] == "Bearer synthetic-credential-S3" }
      refute http.requests.any? { |sent| sent.body.include?(connection.api_key) }
      tools = JSON.parse(http.requests.first.body).fetch("tools").map { |tool| tool.dig("function", "name") }
      assert_includes tools, "billie_inbox"
      refute_includes tools, "billie_transactions_categorize"
      refute tools.any? { |name| name.start_with?("billie_command_") && name != "billie_command_capabilities" }, "the client API conversation is read-only"
      data = JSON.parse(JSON.parse(http.requests.last.body).fetch("messages").last.fetch("content"))
      assert_equal 0, data.dig("data", "statement_drafts")
      assert_equal 0, @other.ai_usage_events.count
      assert_equal [%w[managed gemini], %w[managed gemini]], @user.ai_usage_events.order(:id).pluck(:route, :provider)
    end
    # A rotated S3 credential invalidates the previously displayed route even when its model is unchanged.
    with_managed do
      original = Finance::AskBillie.routing_key(Ai::Router.candidates(@user, "agent").sole)
      with_managed_env("BILLIE_TEST_BAIE_S3_GEMINI_API_KEY" => "synthetic-rotated-agent") do
        post "/api/client/v1/ai/ask", params: {consent: true, route_key: original,
                                               messages: [{role: "user", content: "Check pending drafts"}]}, headers: auth, as: :json
        assert_response :conflict
      end
    end
  end

  test "Categorize with AI from the apps works with no AI setup by the person" do
    auth = app_auth
    with_managed do
      http = Http.new(nil)
      http.define_singleton_method(:request) do |req|
        @requests << req
        body = JSON.parse(req.body)
        food = JSON.parse(body.fetch("input")).fetch("categories").key("Food & dining")
        answers = body.fetch("questions").transform_values { {type: "choice", choice: food, probabilities: {food => 0.99}, confidence: 0.99} }
        reply = Net::HTTPOK.new("1.1", "200", "OK")
        reply.define_singleton_method(:body) { JSON.generate(answers: answers) }
        reply
      end
      stub_method(Net::HTTP, :new, http) do
        post "/api/client/v1/finance/categorize", params: {consent: true, items: [{key: "k1", description: "SYNTHETIC CAFE", direction: "out"}]}, headers: auth, as: :json
      end
      assert_response :success
      assert_equal [{"key" => "k1", "category" => "Food & dining"}], response.parsed_body["assignments"]
      assert_equal "synthetic-credential-S1", http.requests.sole["x-goog-api-key"]
      assert_nil http.requests.sole["Authorization"]
    end
    assert_equal [%w[managed gemini_decisions categorize]], @user.ai_usage_events.pluck(:route, :provider, :task)
  end

  test "only operators reach the AI admin, and plan changes apply without a client update" do
    admin = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US")
    sign_in @user
    get admin_ai_catalog_path
    assert_response :not_found
    with_env("BILLIE_ADMIN_OWNER_IDS" => admin.finance_owner_uid) do
      sign_in admin
      get admin_ai_catalog_path
      assert_response :success
      patch admin_ai_plan_path("free"), params: {plan: {monthly_token_allowance: "1000", allowed_models: "small, big, anthropic:claude-small", routing: "categorize=small\nchat=anthropic:claude-small\nbogus=x"}}
      plan = Ai::Plan.free
      assert_equal [1000, %w[small big anthropic:claude-small], {}], [plan.monthly_token_allowance, plan.allowed_models, plan.routing]
      with_managed do
        assert_equal [["gemini", MODELS["S3"]]], Ai::Router.candidates(@user, "chat").map { |target| [target.processor, target.model] }
      end
      post admin_ai_prices_path, params: {price: {provider: "openai", model: "small", input_micros_per_mtok: "150000", output_micros_per_mtok: "600000", managed: "1"}}
      assert Ai::ModelPrice.find_by!(provider: "openai", model: "small").managed
      post admin_ai_grant_path, params: {user_id: @user.id, plan_key: "ai_pro"}
      assert_equal ["ai_pro", "manual"], Ai::Subscription.find_by!(user: @user).values_at(:plan_key, :billing_provider)
    end
  end

  test "Ask Billie with tools: proposals change nothing until the person confirms them through Billie Command" do
    statement = Finance::Statement.create!(user: @user, filename: "s.csv", currency: "USD", sha256: "e" * 64, transaction_count: 1)
    row = Finance::Transaction.create!(user: @user, statement: statement, booked_on: Date.current, description: "SYNTHETIC CAFE", amount: "-5.00", category: "Uncategorized")
    legacy_connection
    answers = [
      chat_answer("", calls: [{id: "c1", type: "function", function: {name: "billie_command_transaction_recategorize", arguments: JSON.generate(query: "SYNTHETIC CAFE", category: "Food & dining")}}]),
      chat_answer("I proposed a change for you to confirm.")
    ]
    http = Http.new(nil)
    http.define_singleton_method(:request) { |request| (@requests << request) && answers.shift }
    sign_in @user
    with_managed do
      get finance_insights_path
      assert_includes response.body, "BillieWeather AI (Google Gemini)"
      post agent_finance_insights_path, params: {messages: [{role: "user", content: "Tidy my cafe purchase"}]}, as: :json
      assert_response :unprocessable_entity, "consent is required"
      stub_method(Net::HTTP, :new, http) do
        post agent_finance_insights_path, params: {consent: "1", messages: [{role: "user", content: "Tidy my cafe purchase"}]}, as: :json
      end
    end
    assert_response :success
    assert http.requests.all? { |sent| sent.uri.host == "generativelanguage.googleapis.com" }
    proposal = response.parsed_body["proposals"].sole
    assert_equal ["billie_command", "transaction.recategorize"], proposal.values_at("kind", "action")
    assert_equal "Uncategorized", row.reload.category
    post finance_billie_command_confirm_path(proposal["execution_id"]), params: {token: proposal["token"]}, as: :json
    assert_equal "command.completed", response.parsed_body["events"].last["event"]
    assert_equal "Food & dining", row.reload.category
    assert_equal %w[ok ok], @user.ai_usage_events.where(task: "agent").pluck(:status)
  end
end
