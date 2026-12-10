require "test_helper"
require_relative "../../support/billie_method_stub"

# Confirmation integrity (Fable deep architecture, WS09): what the person confirms is re-checked against the CURRENT
# permissions, and a change that was committed is never reported as failed. No provider is called: agent tools are
# invoked directly (as the agent loop would) and System 2 is a MOCKED interpreter.
class BillieCommandGatewayConfirmIntegrityTest < ActiveSupport::TestCase
  include BillieMethodStub

  URLS = ->(name, **params) { "/#{name}?#{params.to_query}" }
  ACCOUNTS = "招商银行有一个储蓄卡现在余额是338950.46，一个人民币信用卡和一个美元信用卡，总额度是170,000，可用额度是99251.3。"

  MockInterpreter = Struct.new(:plan) do
    def interpret(_input, cancel: nil)
      BillieCommand::SystemTwo::Interpreter::Result.new(plan: plan, provider: "mock", model: "mock-model", prompt_version: BillieCommand::SystemTwo::PromptCompiler::VERSION,
        input_tokens: 1, output_tokens: 1, cost_micros: 0, cost_kind: "estimated", usage_event_ids: [], repaired: false, cached: false)
    end
  end

  setup do
    travel_to Time.zone.local(2026, 12, 2, 10)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @checking = @user.finance_bank_accounts.create!(manual: true, name: "Everyday", account_type: "checking", currency: "USD")
  end

  teardown { travel_back }

  def tools_for(user, skill: nil)
    executor = Finance::SmartCommand::Executor.new(user: user, urls: {pages: Hash.new("/app"), transactions: ->(_) { "/app/transactions" }},
      money: ->(amount) { amount.to_s }, category_label: ->(name) { name })
    Ai::Tools.new(user: user, executor: executor, skill: skill)
  end

  def confirm(proposal)
    BillieCommand::Gateway.new(user: @user, urls: URLS).tap { |g| g.confirm(proposal[:execution_id], proposal[:token]) }
  end

  def text_proposal
    tools = tools_for(@user)
    result = tools.call("billie_command_text", {"text" => ACCOUNTS})
    assert_equal "proposed", result[:status], result.inspect
    tools.proposals.sole
  end

  test "a change proposed through the agent's free-text tool is recorded as agent-proposed" do
    proposal = text_proposal
    request = BillieCommand::CommandExecution.find(proposal[:execution_id]).command_request
    assert_equal "agent", request.origin
    assert_equal "system1_server", request.route, "the route still says which layer understood the words"
    typed = BillieCommand::Gateway.new(user: @user, urls: URLS)
    typed_request_id = SecureRandom.uuid
    typed.interpret({"request_id" => typed_request_id, "schema_version" => "1.0", "input" => ACCOUNTS, "locale" => "zh-CN", "client" => "web"})
    assert_nil BillieCommand::CommandRequest.find_by!(user: @user, request_id: typed_request_id).origin, "the same words typed by the person are not agent-proposed"
  end

  test "making agents read-only after the preview refuses a free-text agent proposal at confirmation" do
    proposal = text_proposal
    before = @user.finance_bank_accounts.count
    @user.create_ai_preference!(agent_read_only: true)
    gateway = confirm(proposal)
    assert_equal ["command.failed", "read_only"], [gateway.events.log.last[:event], gateway.events.log.last.dig(:params, :code)]
    assert_equal before, @user.finance_bank_accounts.count, "nothing was created"
    assert_equal "awaiting_confirmation", BillieCommand::CommandExecution.find(proposal[:execution_id]).status
    # Turning the switch back off makes the same preview confirmable again (the refusal changed nothing).
    Ai::Preference.find_by!(user: @user).update!(agent_read_only: false)
    fresh = BillieCommand::Gateway.new(user: @user, urls: URLS)
    fresh.show(proposal[:execution_id])
    token = fresh.events.log.last.dig(:payload, "token")
    done = BillieCommand::Gateway.new(user: @user, urls: URLS).tap { |g| g.confirm(proposal[:execution_id], token) }
    assert_equal "command.completed", done.events.log.last[:event]
    assert_operator @user.finance_bank_accounts.count, :>, before
  end

  test "the person's own typed command is not affected by the agent read-only switch" do
    @user.create_ai_preference!(agent_read_only: true)
    gateway = BillieCommand::Gateway.new(user: @user, urls: URLS)
    gateway.interpret({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => ACCOUNTS, "locale" => "zh-CN", "client" => "web"})
    event = gateway.events.log.last
    assert_equal "command.confirmation_required", event[:event], event.inspect
    done = BillieCommand::Gateway.new(user: @user, urls: URLS).tap { |g| g.confirm(event[:execution_id], event[:payload]["token"]) }
    assert_equal "command.completed", done.events.log.last[:event]
  end

  test "a skill-scoped agent cannot propose a change outside its skill through the free-text tool" do
    tools = tools_for(@user, skill: "billie-budget")
    assert_includes tools.definitions.pluck(:name), "billie_command_text"
    result = tools.call("billie_command_text", {"text" => "午饭25刀"}) # a new expense: not a budget change
    assert_equal({status: "rejected", code: "outside_agent_scope"}, result)
    assert_empty tools.proposals
    assert_equal 0, BillieCommand::CommandExecution.where(user: @user).count, "no preview exists that the person could confirm by mistake"
    assert_equal ["rejected", "agent"], BillieCommand::CommandRequest.where(user: @user).sole.then { |r| [r.status, r.origin] }
    # The same words are still understood as a change in an unrestricted conversation (previewed or asked about).
    open = tools_for(@user)
    assert_includes %w[proposed needs_information], open.call("billie_command_text", {"text" => "午饭25刀"})[:status]
    # Inside its skill the scoped agent still works through the structured tool.
    assert_equal "proposed", tools.call("billie_command_budget_create", {"amount" => "360", "category" => "Food & dining", "budget_period" => "month"})[:status]
  end

  # --- a committed change is never reported as failed ---------------------------------------------------------

  def recategorize_then_ask
    Finance::Ledger.new(@user).create(kind: "expense", amount: "18.40", account_id: @checking.id, booked_on: "2026-12-01", description: "Uber trip")
    steps = [{"intent" => "transaction.recategorize", "parameters" => {"query" => "Uber", "category" => "Transport", "period" => "yesterday"}},
      {"intent" => "spending.query", "parameters" => {"category" => "Transport", "period" => "this_month"}}]
    gateway = BillieCommand::Gateway.new(user: @user, urls: URLS, interpreter: ->(_u, _c) { MockInterpreter.new({"kind" => "plan", "steps" => steps}) }, system_one: nil)
    gateway.interpret({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => "recategorize Uber then tell me transport spending", "locale" => "en", "client" => "web"})
    event = gateway.events.log.last
    assert_equal "command.confirmation_required", event[:event], event.inspect
    event
  end

  test "a database error in the follow-up read after the commit still reports the change as committed" do
    event = recategorize_then_ask
    gateway = BillieCommand::Gateway.new(user: @user, urls: URLS)
    stub_method(BillieCommand::Handlers::SpendingQuery, :new, ->(**) {
      Object.new.tap do |handler|
        handler.define_singleton_method(:origin=) { |_| nil }
        handler.define_singleton_method(:run) { |_step| raise ActiveRecord::StatementInvalid, "MOCKED: statement timeout" }
      end
    }) { gateway.confirm(event[:execution_id], event[:payload]["token"]) }
    assert_equal "Transport", Finance::Transaction.find_by!(user_id: @user.id).category, "the change was saved"
    last = gateway.events.log.last
    assert_equal "command.completed", last[:event], gateway.events.log.map { |e| [e[:event], e[:params]] }.inspect
    assert last[:payload][:committed]
    refute gateway.events.log.any? { |e| e[:event] == "command.failed" }, "a committed change is never reported as failed"
    execution = BillieCommand::CommandExecution.find(event[:execution_id])
    assert_includes %w[committed completed], execution.status
    assert_equal "committed", execution.command_request.execution_outcome
    # A retry of the confirmation replays the committed result; the recategorization is not applied twice.
    audits = Finance::AuditEvent.where(user_id: @user.id).count
    again = BillieCommand::Gateway.new(user: @user, urls: URLS).tap { |g| g.confirm(event[:execution_id], event[:payload]["token"]) }
    assert_equal ["command.completed", true, true], [again.events.log.last[:event], again.events.log.last[:payload][:committed], again.events.log.last[:payload][:replayed]]
    assert_equal audits, Finance::AuditEvent.where(user_id: @user.id).count
  end

  test "a follow-up read that is refused after the commit does not report the change as not committed" do
    event = recategorize_then_ask
    gateway = BillieCommand::Gateway.new(user: @user, urls: URLS)
    stub_method(BillieCommand::Handlers::SpendingQuery, :new, ->(**) {
      Object.new.tap do |handler|
        handler.define_singleton_method(:origin=) { |_| nil }
        handler.define_singleton_method(:run) { |_step| raise BillieCommand::Handlers::Base::Refused, "module_unavailable" }
      end
    }) { gateway.confirm(event[:execution_id], event[:payload]["token"]) }
    assert_equal "command.completed", gateway.events.log.last[:event]
    refute gateway.events.log.any? { |e| e[:event] == "command.failed" }
    assert_equal ["completed", "committed"], BillieCommand::CommandRequest.find_by!(user_id: @user.id).then { |r| [r.status, r.execution_outcome] }
  end

  test "an unexpected error in the follow-up read after the commit still reports the change as committed" do
    event = recategorize_then_ask
    gateway = BillieCommand::Gateway.new(user: @user, urls: URLS)
    stub_method(BillieCommand::Handlers::SpendingQuery, :new, ->(**) {
      Object.new.tap do |handler|
        handler.define_singleton_method(:origin=) { |_| nil }
        handler.define_singleton_method(:run) { |_step| raise NoMethodError, "MOCKED: bug in a read handler" }
      end
    }) { gateway.confirm(event[:execution_id], event[:payload]["token"]) }
    assert_equal "Transport", Finance::Transaction.find_by!(user_id: @user.id).category, "the change was saved"
    assert_equal "command.completed", gateway.events.log.last[:event]
    assert gateway.events.log.last[:payload][:committed]
    assert_equal ["completed", "committed"], BillieCommand::CommandRequest.find_by!(user_id: @user.id).then { |r| [r.status, r.execution_outcome] }
  end

  test "a database error before the commit is a clean failure and the preview can be confirmed again" do
    event = recategorize_then_ask
    gateway = BillieCommand::Gateway.new(user: @user, urls: URLS)
    stub_method(BillieCommand::Handlers::Recategorize, :new, ->(**) {
      Object.new.tap do |handler|
        handler.define_singleton_method(:origin=) { |_| nil }
        handler.define_singleton_method(:prepare) { |_step, lock:| raise ActiveRecord::LockWaitTimeout, "MOCKED: lock timeout" }
      end
    }) { gateway.confirm(event[:execution_id], event[:payload]["token"]) }
    last = gateway.events.log.last
    assert_equal ["command.failed", "execution_error", false], [last[:event], last.dig(:params, :code), last[:payload][:committed]]
    refute_equal "Transport", Finance::Transaction.find_by!(user_id: @user.id).category
  end
  test "a request id reused for different words is refused instead of reporting the first command's state" do
    request_id = SecureRandom.uuid
    first = BillieCommand::Gateway.new(user: @user, urls: URLS)
    first.interpret({"request_id" => request_id, "schema_version" => "1.0", "input" => ACCOUNTS, "locale" => "zh-CN", "client" => "web"})
    assert_equal "command.confirmation_required", first.events.log.last[:event]
    other = BillieCommand::Gateway.new(user: @user, urls: URLS)
    other.interpret({"request_id" => request_id, "schema_version" => "1.0", "input" => "午饭25刀", "locale" => "zh-CN", "client" => "web"})
    assert_equal ["command.failed", "request_id_reused"], [other.events.log.last[:event], other.events.log.last.dig(:params, :code)]
    assert_nil other.events.log.last[:payload]["token"], "no confirmation token for the first command leaks to the second"
    same = BillieCommand::Gateway.new(user: @user, urls: URLS)
    same.interpret({"request_id" => request_id, "schema_version" => "1.0", "input" => ACCOUNTS, "locale" => "zh-CN", "client" => "web"})
    assert_equal "command.confirmation_required", same.events.log.last[:event], "the genuine retry still recovers its preview"
    assert_equal 1, BillieCommand::CommandRequest.where(user: @user).count
  end
end
