require "support/billie_method_stub"
require "support/managed_ai_helpers"

# BAIE_TOOL_COVERAGE.md verification sequence, shared helpers. Two synthetic owners, frozen time, and the REAL
# authenticated entry points:
#   command!   POST /app/command/v1/interpret (Finance::BillieCommandsController). Only the System 2 interpreter is
#              MOCKED (it returns the plan under test); System 1 is bypassed so the plan reaches the validator intact.
#   ask_read!  POST /app/assistant/messages (Finance::AssistantController → AskBillieGlobal → AskBillie → Ai::Tools).
#              The S3 provider adapter is MOCKED: it calls one tool, then answers. The tool's output is read back from
#              the request the mocked provider received, i.e. exactly what the model would have seen.
module BaieToolVerification
  extend ActiveSupport::Concern

  included { include Devise::Test::IntegrationHelpers }

  include BillieMethodStub
  include ManagedAiHelpers

  TODAY = Time.zone.local(2026, 12, 2, 10)

  NullParser = Struct.new(:x) do
    def parse(*) = nil
  end

  def setup_owners
    travel_to TODAY
    @owner = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US", time_zone: "UTC")
    @intruder = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US", time_zone: "UTC")
    [@owner, @intruder].each do |user|
      Finance::Profile.find_or_create_by!(user: user).update!(currency: "USD")
      Finance::AskBilliePermission.update!(user, "allowed")
      Finance::Category.ensure_seeded!(user)
    end
  end

  def statement_for(user, currency = "USD")
    @statements ||= {}
    @statements[[user.id, currency]] ||= user.finance_statements.create!(filename: "synthetic-#{currency}.csv", currency: currency,
      sha256: SecureRandom.hex(32), transaction_count: 1)
  end

  def entry(user, on, amount, kind:, category: "Uncategorized", description: "SYNTHETIC", currency: "USD", **extra)
    user.finance_transactions.create!(statement: statement_for(user, currency), booked_on: on, description: description, amount: amount.to_s,
      kind: kind, category: category, **extra)
  end

  def step(intent, parameters = {}, missing: []) = {"intent" => intent, "parameters" => parameters.transform_values { |v| v.is_a?(Numeric) ? v.to_s : v }, "missing_fields" => missing, "ambiguities" => []}

  # Runs a plan through the authenticated command endpoint as `user`; returns the event list.
  def command!(steps, user: @owner, request_id: SecureRandom.uuid)
    sign_in user
    plan = {"kind" => "plan", "steps" => Array(steps)}
    interpreter = Object.new
    interpreter.define_singleton_method(:interpret) do |*_args, **_kwargs|
      BillieCommand::SystemTwo::Interpreter::Result.new(plan: plan, provider: "mock", model: "mock", prompt_version: "mock", input_tokens: 0, output_tokens: 0,
        cost_micros: 0, cost_kind: "none", usage_event_ids: [], repaired: false, cached: false)
    end
    stub_method(BillieCommand::SystemTwo::Interpreter, :new, ->(*_a, **_k) { interpreter }) do
      stub_method(BillieCommand::SystemOne::Parser, :new, ->(*_a, **_k) { NullParser.new }) do
        post finance_billie_command_interpret_path, params: {request_id: request_id, schema_version: "1.0", input: "baie verification step", locale: "en", client: "web"}, as: :json
      end
    end
    assert_response :success
    response.parsed_body.fetch("events")
  end

  def last_event(events) = events.last

  def card_of(events, intent = nil)
    cards = events.last.dig("payload", "cards") || []
    intent ? cards.find { |card| card["intent"] == intent } : cards.first
  end

  def confirm!(event, user: @owner, acknowledged: false, token: nil)
    sign_in user
    post finance_billie_command_confirm_path(event.fetch("execution_id")), params: {token: token || event.dig("payload", "token"), acknowledged: acknowledged}, as: :json
    assert_response :success
    response.parsed_body.fetch("events")
  end

  # Mocked S3 adapter: replies in order, recording every request body.
  def mocked_adapter(replies)
    bodies = (@provider_bodies = [])
    adapter = Ai::Adapters::OpenaiChat.new(provider: "gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
      api_key: "synthetic", model: ManagedAiHelpers::MODELS["S3"], retries: 0)
    adapter.define_singleton_method(:perform) do |request, _uri, timeout:|
      bodies << JSON.parse(request.body)
      http = Net::HTTPOK.new("1.1", "200", "OK")
      body = JSON.generate(choices: [{message: replies.shift || raise("unexpected provider call"), finish_reason: "stop"}], usage: {prompt_tokens: 10, completion_tokens: 2})
      http.define_singleton_method(:body) { body }
      http
    end
    adapter
  end

  # One read through the assistant entry point; returns the parsed tool output the model received (or the
  # response when no tool ran).
  def ask_read!(tool, arguments = {}, user: @owner, answer: "Done.")
    sign_in user
    replies = [{role: "assistant", content: "", tool_calls: [{id: "read_1", type: "function", function: {name: tool, arguments: JSON.generate(arguments)}}]},
      {role: "assistant", content: answer}]
    with_managed do
      stub_method(Ai::LayerConfig, :adapter, mocked_adapter(replies)) do
        post finance_assistant_messages_path, params: {question: "baie verification", page: "dashboard"}, as: :json
      end
    end
    assert_response :success
    @assistant_response = response.parsed_body
    tool_message = @provider_bodies.second&.fetch("messages")&.find { |message| message["role"] == "tool" }
    tool_message ? JSON.parse(tool_message.fetch("content")) : nil
  end

  def assistant_tools_offered = Array(@provider_bodies.first&.fetch("tools", nil)).map { |tool| tool.dig("function", "name") }

  # Every financial table's row count, to prove a read or simulation stored nothing.
  def ledger_fingerprint(user)
    {transactions: Finance::Transaction.where(user_id: user.id).pluck(:id, :amount, :category, :excluded, :updated_at),
     accounts: user.finance_bank_accounts.pluck(:id, :name, :updated_at), budgets: user.finance_budgets.pluck(:id, :amount, :updated_at),
     rules: user.finance_recurring_rules.pluck(:id, :next_on, :paused, :updated_at), assets: Finance::FixedAsset.where(user_id: user.id).pluck(:id, :updated_at),
     audits: Finance::AuditEvent.where(user: user).count, executions: BillieCommand::CommandExecution.owned_by(user).where(status: %w[committed completed]).count}
  end
end
