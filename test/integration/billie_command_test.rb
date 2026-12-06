require "test_helper"
require "support/community_support_helpers"
require "support/billie_method_stub"

# Billie Command HTTP endpoints (Finance::BillieCommandsController) and Support Admin › Command
# Intelligence. System 2 is not called here: requests use browser (System 1) plans or fail before AI.
class BillieCommandTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include CommunitySupportHelpers
  include BillieMethodStub

  setup do
    travel_to Time.zone.local(2026, 12, 1, 12)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @other = create(:onboarded_user, usage_region: "US")
  end

  teardown { travel_back }

  def navigate_body(page = "categories", request_id: SecureRandom.uuid)
    {request_id: request_id, schema_version: "1.0", input: "open #{page}", locale: "en", client: "web",
     client_plan: {protocol: "nlae/1", status: "ready", intent: {actionId: "app.navigate"}, arguments: {page: {value: page}}}}
  end

  test "every endpoint needs a signed-in person" do
    post finance_billie_command_interpret_path, params: navigate_body, as: :json
    assert_response :unauthorized
    get finance_billie_command_registry_path, as: :json
    assert_response :unauthorized
    post finance_billie_command_undo_path, params: {token: "x" * 30}, as: :json
    assert_response :unauthorized
    post finance_billie_command_interpret_path, params: navigate_body.to_json,
      headers: {"Content-Type" => "application/json", "Accept" => "text/event-stream"}
    assert_includes [401, 302], response.status, "an unauthenticated stream is refused, never a 500"
  end

  test "a browser-parsed navigation runs through the server and returns events" do
    sign_in @user
    post finance_billie_command_interpret_path, params: navigate_body, as: :json
    assert_response :success
    assert_includes response.headers["Cache-Control"], "no-store"
    events = response.parsed_body["events"]
    assert_equal "command.completed", events.last["event"]
    assert_equal "/app/categories", events.last.dig("payload", "cards", 0, "url").split("?").first
    assert_equal events.map { |e| e["sequence"] }, (1..events.size).to_a
  end

  test "interpret streams server-sent events when asked" do
    sign_in @user
    post finance_billie_command_interpret_path, params: navigate_body.to_json,
      headers: {"Content-Type" => "application/json", "Accept" => "text/event-stream"}
    assert_response :success
    assert_equal "text/event-stream", response.media_type
    assert_includes response.body, "event: command.received"
    assert_includes response.body, "event: command.completed"
  end

  test "a System 2 command streams through the real interpreter path (provider MOCKED)" do
    @user.update!(managed_ai_consented_at: Time.current)
    sign_in @user
    seen = nil
    plan = {kind: "plan", question: "", reason: "", steps: [{intent: "net_worth.query", parameters: [], items: [], missing_fields: [], ambiguities: []}]}.to_json
    target = Ai::Router::Target.new(processor: "gemini", model: "mock", tier: "S3")
    fake = ->(user:, request:, cancel: nil, **) {
      seen = cancel
      Ai::Gateway::Result.new(response: Ai::Response.new(text: plan, model: "mock"), target: target, usage_event_ids: [])
    }
    stub_method(Ai::Gateway, :complete, fake) do
      post finance_billie_command_interpret_path, params: {request_id: SecureRandom.uuid, schema_version: "1.0", input: "tell me something about my money situation", locale: "en"}.to_json,
        headers: {"Content-Type" => "application/json", "Accept" => "text/event-stream"}
    end
    assert_response :success
    assert_includes response.body, "event: command.completed"
    assert_respond_to seen, :cancelled?, "adapters need an object answering #cancelled?"
    refute seen.cancelled?
  end

  test "malformed and oversized bodies are refused" do
    sign_in @user
    post finance_billie_command_interpret_path, params: "{not json", headers: {"CONTENT_TYPE" => "application/json", "Accept" => "application/json"}
    assert_response :bad_request
    sign_in @user # the unreadable request never reached the session
    post finance_billie_command_interpret_path, params: {input: "x" * 20_000}, as: :json
    assert_response :content_too_large
  end

  test "executions belong to their owner" do
    sign_in @user
    @user.finance_bank_accounts.create!(manual: true, name: "Cash", account_type: "cash", currency: "USD")
    gateway = BillieCommand::Gateway.new(user: @user, urls: ->(name, **p) { "/#{name}" }, interpreter: ->(_u, _c) {
      Struct.new(:x) {
        def interpret(*, **) = BillieCommand::SystemTwo::Interpreter::Result.new(plan: {"kind" => "plan", "steps" => [{"intent" => "transaction.create", "parameters" => {"amount" => "5"}, "missing_fields" => [], "ambiguities" => []}]},
          provider: "mock", model: "mock", prompt_version: "t", input_tokens: 0, output_tokens: 0, cost_micros: 0, cost_kind: "none", usage_event_ids: [], repaired: false, cached: false)
      }.new
    })
    gateway.interpret({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => "5"})
    event = gateway.events.log.last
    assert_equal "command.confirmation_required", event[:event]
    sign_in @other
    get finance_billie_command_execution_path(event[:execution_id]), as: :json
    assert_equal "not_found", response.parsed_body["events"].last.dig("params", "code")
    post finance_billie_command_confirm_path(event[:execution_id]), params: {token: event[:payload]["token"]}, as: :json
    assert_equal "not_found", response.parsed_body["events"].last.dig("params", "code")
    assert_equal 0, Finance::Transaction.count
    sign_in @user
    post finance_billie_command_confirm_path(event[:execution_id]), params: {token: event[:payload]["token"]}, as: :json
    assert_equal "command.completed", response.parsed_body["events"].last["event"]
    assert_equal 1, Finance::Transaction.where(user_id: @user.id).count
    get finance_billie_command_execution_path(event[:execution_id]), as: :json
    assert_equal "command.completed", response.parsed_body["events"].last["event"], "the final state can be recovered after a lost connection"
  end

  test "finance pages mount the command panel with the v1 endpoints; admin and public pages do not" do
    sign_in @user
    get finance_dashboard_path
    assert_response :success
    assert_select "[data-smart-command][data-interpret-url='/app/command/v1/interpret'][data-command-undo-url='/app/command/v1/undo'][data-execution-url-template='/app/command/v1/executions/__ID__']"
    assert_select "script[src^='/billie-command.js']"
    sign_out @user
    get root_path
    assert_select "[data-smart-command]", 0
  end

  test "archiving a suggested account prevents confirming or creating a shortcut to it" do
    sign_in @user
    account = @user.finance_bank_accounts.create!(manual: true, name: "Travel", account_type: "checking", currency: "USD")
    suggestion = BillieCommand::Preference.create!(user: @user, kind: "default_account", key: "expense", value: account.id.to_s,
      status: "suggested", provenance: "inferred")
    account.update!(archived_at: Time.current)
    patch finance_billie_command_preferences_confirm_path(suggestion)
    assert_response :see_other
    assert flash[:alert]
    assert_equal "suggested", suggestion.reload.status
    post finance_billie_command_preferences_path, params: {preference: {kind: "account_alias", key: "travel", value: account.id.to_s}}
    refute BillieCommand::Preference.exists?(user: @user, kind: "account_alias", key: "travel")
    account.update!(archived_at: nil)
    post finance_billie_command_preferences_path, params: {preference: {kind: "account_alias", key: "travel", value: "#{account.id}-old"}}
    refute BillieCommand::Preference.exists?(user: @user, kind: "account_alias", key: "travel")
    patch finance_billie_command_preferences_confirm_path(suggestion)
    assert_equal "confirmed", suggestion.reload.status
  end

  test "command shortcuts: only my own, validated against my records, confirm/delete/reset" do
    mine = @user.finance_bank_accounts.create!(manual: true, name: "Blue card", account_type: "credit_card", currency: "USD")
    theirs = @other.finance_bank_accounts.create!(manual: true, name: "Their card", account_type: "credit_card", currency: "USD")
    other_pref = BillieCommand::Preference.create!(user: @other, kind: "account_alias", key: "secret", value: theirs.id.to_s, status: "confirmed", provenance: "explicit")
    suggestion = BillieCommand::Preference.create!(user: @user, kind: "default_account", key: "expense", value: mine.id.to_s, status: "suggested", provenance: "inferred")
    get finance_billie_command_preferences_path
    assert_response :redirect
    sign_in @user
    get finance_billie_command_preferences_path
    assert_response :success
    assert_select "[data-command-preferences='suggested'] [data-preference='#{suggestion.id}']"
    refute_includes response.body, "secret"
    post finance_billie_command_preferences_path, params: {preference: {kind: "account_alias", key: "小蓝卡", value: theirs.id}}
    refute BillieCommand::Preference.exists?(user: @user, key: "小蓝卡"), "another person's account can't be a target"
    post finance_billie_command_preferences_path, params: {preference: {kind: "account_alias", key: " 小蓝卡 ", value: mine.id}}
    assert_equal ["confirmed", mine.id.to_s], BillieCommand::Preference.find_by!(user: @user, key: "小蓝卡").values_at(:status, :value)
    patch finance_billie_command_preferences_confirm_path(suggestion)
    assert_equal "confirmed", suggestion.reload.status
    delete finance_billie_command_preferences_destroy_path(other_pref)
    assert_response :not_found
    assert BillieCommand::Preference.exists?(other_pref.id)
    delete finance_billie_command_preferences_reset_path
    assert_equal 0, BillieCommand::Preference.where(user: @user).count
    assert BillieCommand::Preference.exists?(other_pref.id)
  end

  test "the registry lists commands, without any data" do
    sign_in @user
    get finance_billie_command_registry_path, as: :json
    assert_response :success
    assert_equal "billie-command/1.0", response.parsed_body["protocol"]
    assert response.parsed_body["commands"].any? { |c| c["id"] == "transaction.create" && c["confirmation"] == "confirm" }
  end

  test "Command Intelligence is for administrators only and shows metadata, never input text" do
    sign_in @user
    with_env("BILLIE_COMMAND_RAW_RETENTION_DAYS" => "5") do
      post finance_billie_command_interpret_path, params: navigate_body("categories").merge(input: "secret words 12345"), as: :json
    end
    get admin_command_intelligence_path
    assert_response :not_found
    # An administrator as User#developer? defines it (with two-factor while that is required, without once it is removed).
    admin = create(:onboarded_user, usage_region: "US")
    with_env("BILLIE_ADMIN_OWNER_IDS" => admin.finance_owner_uid) do
      sign_in admin
      get admin_command_intelligence_path(days: 7)
      assert_response :success
      assert_select "[data-metric='total']", text: "1"
      assert_select "[data-metric='system1_rate']", text: "100.0%"
      assert_select "[data-command-intelligence='by_user'] th", text: /#{Regexp.escape(@user.email)}/
      assert_select "[data-metric-caveat]"
      refute_includes response.body, "secret words"
    end
  end
end
