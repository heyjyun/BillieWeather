require "test_helper"
require "support/billie_method_stub"
require "support/managed_ai_helpers"

# Billie Command for local-first apps (ClientApi::V1::CommandsController): interpretation only. System 2 is
# MOCKED (Ai::Gateway.complete stubbed); no provider is ever called and no financial record is touched.
class ClientApiCommandsTest < ActionDispatch::IntegrationTest
  include BillieMethodStub
  include ManagedAiHelpers

  setup do
    travel_to Time.zone.local(2026, 12, 2, 12)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
  end

  teardown { travel_back }

  def auth(user = @user)
    token, = ClientApi::SessionToken.issue(user)
    {"Authorization" => "Bearer #{token}", "Content-Type" => "application/json", "Accept" => "application/json"}
  end

  def body(input, **extra)
    {request_id: SecureRandom.uuid, schema_version: "1.0", input: input, locale: "zh-CN", client: "desktop",
     entities: {accounts: [{ref: "dev-acct-7", name: "Chase Sapphire", type: "credit_card", currency: "USD"}], categories: ["Food & dining", "Restaurants"]}}.merge(extra)
  end

  def no_provider
    stub_method(Ai::Gateway, :complete, ->(**) { raise "provider must not be called" }) { yield }
  end

  test "a bearer token is required" do
    post client_api_v1_commands_interpret_path, params: body("午饭25刀").to_json, headers: {"Content-Type" => "application/json"}
    assert_response :unauthorized
    get client_api_v1_commands_registry_path
    assert_response :unauthorized
  end

  test "the registry lists the person's available commands" do
    get client_api_v1_commands_registry_path, headers: auth
    assert_response :success
    assert_equal "billie-command/1.0", response.parsed_body["protocol"]
    assert response.parsed_body["commands"].any? { |c| c["id"] == "transaction.create" }
  end

  test "System 1 interprets locally known commands without any provider call and executes nothing" do
    no_provider do
      post client_api_v1_commands_interpret_path, params: body("今天星巴克花了6.5美元，用Chase信用卡").to_json, headers: auth
    end
    assert_response :success
    json = response.parsed_body
    assert_equal "system1_server", json["route"]
    step = json.dig("plan", "steps", 0)
    assert_equal "transaction.create", step["intent"]
    assert_equal ["6.50", "USD", "dev-acct-7"], step["parameters"].values_at("amount", "currency", "account"), "the account is the app's own ref"
    assert_equal "intent.resolved", json["events"].last["event"]
    assert_equal 0, Finance::Transaction.count
    record = BillieCommand::CommandRequest.find_by!(user_id: @user.id)
    assert_equal ["desktop", "system1_server", "interpreted"], record.values_at(:client, :route, :status)
    assert_equal 0, BillieCommand::CommandExecution.count
  end

  test "a negated action is answered locally as unsupported" do
    no_provider do
      post client_api_v1_commands_interpret_path, params: body("不要记录这笔25美元的午饭").to_json, headers: auth
    end
    assert_equal ["unsupported", "negated"], response.parsed_body["plan"].values_at("kind", "reason")
  end

  test "System 2 is used only when System 1 abstains (provider MOCKED)" do
    @user.update!(managed_ai_consented_at: Time.current)
    plan = {kind: "plan", question: "", reason: "", steps: [{intent: "spending.query", parameters: [{name: "period", value: "last_month"}], items: [], missing_fields: [], ambiguities: []}]}.to_json
    target = Ai::Router::Target.new(processor: "gemini", model: "mock", tier: "S3")
    seen = nil
    fake = ->(user:, request:, **) {
      seen = request
      Ai::Gateway::Result.new(response: Ai::Response.new(text: plan, model: "mock"), target: target, usage_event_ids: [])
    }
    stub_method(Ai::Gateway, :complete, fake) do
      post client_api_v1_commands_interpret_path, params: body("zzz 这个东西上回大概怎么样了").to_json, headers: auth
    end
    assert_response :success
    assert_equal "system2", response.parsed_body["route"]
    assert_equal "spending.query", response.parsed_body.dig("plan", "steps", 0, "intent")
    # Since e5ea8072/92e0368c the instructions are the cache-stable A+B+C prefix (no per-person data), and the
    # message carries only the entities the input names (minimal entities). This input names no account.
    refute_includes seen.instructions, "Chase Sapphire", "per-person data stays out of the cache-stable instructions"
    refute_includes seen.instructions, "dev-acct-7x"
    sent = seen.messages.map { |m| (m[:content] || m["content"]).to_s }.join("\n")
    refute_includes sent, "Chase Sapphire", "accounts the input does not name are not sent to the provider"
  end

  test "without the BillieWeather AI permission System 2 is refused as ai_not_allowed; without AI, ai_unavailable" do
    post client_api_v1_commands_interpret_path, params: body("zzz 这个东西上回大概怎么样了").to_json, headers: auth
    assert_equal "ai_unavailable", response.parsed_body["events"].last.dig("params", "code"), "no managed AI is configured in this environment"
    with_managed do
      stub_method(Ai::Gateway, :complete, ->(**) { raise Ai::Error, :blocked_by_policy }) do
        post client_api_v1_commands_interpret_path, params: body("zzz 这个东西上回大概怎么样了").to_json, headers: auth
      end
    end
    assert_response :success
    assert_nil response.parsed_body["plan"]
    assert_equal "ai_not_allowed", response.parsed_body["events"].last.dig("params", "code")
  end

  test "client entities are bounded and never become identities" do
    accounts = Array.new(150) { |i| {ref: "a#{i}", name: "Acct #{i}", type: "bogus", currency: "ZZZ"} } + [{ref: "bad ref!", name: "X"}, {ref: "a999", name: "x" * 500}]
    no_provider do
      post client_api_v1_commands_interpret_path, params: body("打开预算", entities: {accounts: accounts, categories: Array.new(500) { |i| "C#{i}" }}).to_json, headers: auth
    end
    assert_response :success
    assert_equal "navigation.open", response.parsed_body.dig("plan", "steps", 0, "intent")
    post client_api_v1_commands_interpret_path, params: "x" * 40_000, headers: auth
    assert_response :content_too_large
  end

  test "a repeated request id is not interpreted again and gets the original plan back" do
    payload = body("打开预算")
    no_provider { post client_api_v1_commands_interpret_path, params: payload.to_json, headers: auth }
    first = response.parsed_body
    assert first["plan"], first.inspect
    no_provider { post client_api_v1_commands_interpret_path, params: payload.to_json, headers: auth }
    assert_response :success
    assert_equal "replayed", response.parsed_body["events"].last.dig("params", "code")
    assert_equal first["plan"], response.parsed_body["plan"], "the retry returns the plan the lost response carried"
    assert_equal [first["route"], first["rule_id"], true], response.parsed_body.values_at("route", "rule_id", "replayed")
    assert_equal 1, BillieCommand::CommandRequest.where(user_id: @user.id).count
  end

  test "a retry after a lost System 2 response returns the same plan without a second provider call (provider MOCKED)" do
    @user.update!(managed_ai_consented_at: Time.current)
    plan = {kind: "plan", question: "", reason: "", steps: [{intent: "spending.query", parameters: [{name: "period", value: "last_month"}], items: [], missing_fields: [], ambiguities: []}]}.to_json
    target = Ai::Router::Target.new(processor: "gemini", model: "mock", tier: "S3")
    calls = 0
    fake = ->(user:, request:, **) {
      calls += 1
      Ai::Gateway::Result.new(response: Ai::Response.new(text: plan, model: "mock"), target: target, usage_event_ids: [])
    }
    payload = body("zzz 这个东西上回大概怎么样了")
    stub_method(Ai::Gateway, :complete, fake) { post client_api_v1_commands_interpret_path, params: payload.to_json, headers: auth }
    first = response.parsed_body
    assert_equal ["system2", 1], [first["route"], calls]
    Rails.cache.clear # the retry must not depend on the short-lived System 2 cache
    no_provider { post client_api_v1_commands_interpret_path, params: payload.to_json, headers: auth }
    assert_equal first["plan"], response.parsed_body["plan"]
    assert_equal 1, calls, "the provider was called (and billed) once"
    record = BillieCommand::CommandRequest.find_by!(user_id: @user.id)
    assert_operator record.interpretation_expires_at, :<=, 1.day.from_now
    # The stored plan is erased by retention once it expires; a later retry is then told to send a new request.
    travel 25.hours
    BillieCommand::Observability::Retention.call
    assert_nil record.reload.interpretation
    no_provider { post client_api_v1_commands_interpret_path, params: payload.to_json, headers: auth.merge("Authorization" => "Bearer #{ClientApi::SessionToken.issue(@user).first}") }
    assert_equal [nil, "duplicate_request"], [response.parsed_body["plan"], response.parsed_body["events"].last.dig("params", "code")]
  end

  test "a request id reused for different words is refused, and a failed interpretation replays its failure" do
    request_id = SecureRandom.uuid
    no_provider do
      post client_api_v1_commands_interpret_path, params: body("打开预算", request_id: request_id).to_json, headers: auth
      post client_api_v1_commands_interpret_path, params: body("打开分类", request_id: request_id).to_json, headers: auth
    end
    assert_response :conflict
    assert_equal "request_id_reused", response.parsed_body["error"]
    # System 2 is refused (MOCKED: the gateway answers consent_required); the retry reports the same refusal without
    # asking the gateway again.
    failed = body("zzz 这个东西上回大概怎么样了")
    calls = 0
    refuse = ->(**) { calls += 1 and raise Ai::Error, :consent_required }
    2.times do
      stub_method(Ai::Gateway, :complete, refuse) { post client_api_v1_commands_interpret_path, params: failed.to_json, headers: auth }
      assert_response :success
      assert_nil response.parsed_body["plan"]
      assert_equal "ai_not_allowed", response.parsed_body["events"].last.dig("params", "code")
    end
    assert_equal 1, calls, "the failure is replayed, not interpreted again"
    assert_equal 1, BillieCommand::CommandRequest.where(user_id: @user.id, request_id: failed[:request_id]).count
  end

  test "an interrupted interpretation is reported as in progress, then taken over by a later retry" do
    payload = body("打开预算")
    request = BillieCommand::Protocol.parse_request(payload.deep_stringify_keys)
    record, = BillieCommand::Observability::RequestLogger.start(@user, request) # the first request died right here
    no_provider { post client_api_v1_commands_interpret_path, params: payload.to_json, headers: auth }
    assert_equal [nil, true, "in_progress"], [response.parsed_body["plan"], response.parsed_body["pending"], response.parsed_body["events"].last.dig("params", "code")]
    travel 3.minutes
    no_provider { post client_api_v1_commands_interpret_path, params: payload.to_json, headers: auth.merge("Authorization" => "Bearer #{ClientApi::SessionToken.issue(@user).first}") }
    assert response.parsed_body["plan"], response.parsed_body.inspect
    assert_equal "interpreted", record.reload.status
    assert_equal 1, BillieCommand::CommandRequest.where(user_id: @user.id).count
  end
end
