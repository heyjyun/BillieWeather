require "test_helper"

# Multi-turn Answer → Action through BillieCommand::Gateway: follow-ups use what the conversation established, so
# nothing is repeated, and every resulting change still goes through preview and confirmation. System 2 is a MOCK
# that fails the test if called.
class BillieCommandConversationTest < ActiveSupport::TestCase
  REGRESSION = "招商银行有一个储蓄卡现在余额是338950.46，一个人民币信用卡和一个美元信用卡，有些美元它自动结算成人民币，信用卡里面是共享一个账户，我只能看到每月账单和可用额度，实际欠款不知道咋说，因为每个月有分期付款，总额度是170,000，可用额度是99251.3。"
  URLS = ->(name, **params) { "/#{name}?#{params.to_query}" }

  class NoModel
    def interpret(*) = raise("System 2 must not be called")
  end

  # MOCKED System 2 for requests that cannot be understood without context: it asks a question (no provider call).
  class AsksModel
    def interpret(*)
      BillieCommand::SystemTwo::Interpreter::Result.new(plan: {"kind" => "clarification", "steps" => [], "question" => "unclear"}, provider: "mock", model: "mock",
        prompt_version: BillieCommand::SystemTwo::PromptCompiler::VERSION, input_tokens: 0, output_tokens: 0, cost_micros: 0, cost_kind: "estimated", usage_event_ids: [],
        repaired: false, cached: false)
    end
  end

  setup do
    travel_to Time.zone.local(2026, 12, 2, 10)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @bofa = @user.finance_bank_accounts.create!(manual: true, name: "BofA Checking", account_type: "checking", currency: "USD")
    ledger = Finance::Ledger.new(@user)
    ledger.create(kind: "expense", amount: "300", account_id: @bofa.id, booked_on: "2026-11-15", description: "Dinner", category: "Food & dining")
    ledger.create(kind: "expense", amount: "100", account_id: @bofa.id, booked_on: "2026-11-20", description: "Lunch", category: "Food & dining")
    ledger.create(kind: "expense", amount: "45.50", account_id: @bofa.id, booked_on: "2026-11-21", description: "Metro", category: "Transport")
    @conversation = SecureRandom.uuid
  end

  teardown { travel_back }

  def say(input, page: "overview", conversation: @conversation, user: @user, model: NoModel)
    g = BillieCommand::Gateway.new(user: user, urls: URLS, interpreter: ->(_u, _c) { model.new })
    g.interpret({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => input, "locale" => "zh-CN", "client" => "web",
                 "context" => {"current_page" => page, "conversation_id" => conversation}.compact})
    g
  end

  def last(g) = g.events.log.last
  def kind(g) = g.events.log.find { |e| e[:event] == "intent.classified" }&.dig(:params, :kind)

  def confirm(event)
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(event[:execution_id], event[:payload]["token"])
    c.events.log.last
  end

  test "answer → action: the budget uses the amount just answered, without repeating it" do
    first = say("上个月餐饮花了多少钱？")
    assert_equal "400.00", last(first)[:payload][:cards].first[:amount]
    follow = say("下个月预算就按这个数的90%")
    assert_equal "FOLLOW_UP", kind(follow)
    event = last(follow)
    assert_equal "command.confirmation_required", event[:event], event.inspect
    change = event[:payload]["cards"].first
    assert_equal ["budget", "360.00"], [change["entity"], change["changes"].first["after"]]
    assert_equal 0, @user.finance_budgets.count, "a follow-up still waits for confirmation"
    confirm(event)
    assert_equal BigDecimal("360"), @user.finance_budgets.find_by!(category: "Food & dining").amount
  end

  test "ellipsis: '交通呢？' asks the same question for another category" do
    say("上个月餐饮花了多少钱？")
    follow = say("交通呢？")
    assert_equal "FOLLOW_UP", kind(follow)
    card = last(follow)[:payload][:cards].first
    assert_equal ["spending", "Transport", "45.50"], card.values_at(:metric, :category, :amount)
  end

  test "an open clarification is answered with one word: the described account is proposed, nothing repeated" do
    asked = say("我有一个工商银行储蓄卡")
    assert_equal "command.clarification_required", last(asked)[:event]
    follow = say("添加")
    event = last(follow)
    assert_equal "command.confirmation_required", event[:event], event.inspect
    items = event[:payload]["cards"].first["items"]
    assert_equal [["account", "savings", "CNY"]], items.map { |i| [i["entity"], i.dig("fields", "account_type", "value"), i.dig("fields", "currency", "value")] }
  end

  test "the pending preview is edited by a follow-up; the old preview is cancelled and the edited one is what gets saved" do
    first = last(say(REGRESSION, page: "accounts"))
    edited = say("可用额度改成10万")
    event = last(edited)
    assert_equal "command.confirmation_required", event[:event], event.inspect
    facility = event[:payload]["cards"].first["items"].find { |i| i["entity"] == "credit_facility" }["fields"]
    assert_equal ["100000.00", "70000.00"], [facility.dig("available_credit", "value"), facility.dig("utilized_credit", "value")]
    assert_equal "cancelled", BillieCommand::CommandExecution.find(first[:execution_id]).status
    stale = confirm(first)
    assert_equal "command.failed", stale[:event], "the superseded preview can no longer be confirmed"
    assert_equal "command.completed", confirm(event)[:event]
    credit = @user.finance_bank_accounts.find_by!(account_type: "credit_card")
    assert_equal BigDecimal("100000"), Finance::CreditFacilityProfile.find_by!(bank_account: credit).available_credit
  end

  test "a card is removed from the pending preview, and another account is added to it" do
    say(REGRESSION, page: "accounts")
    removed = last(say("不要美元卡"))
    items = removed[:payload]["cards"].first["items"]
    usd = items.find { |i| i["entity"] == "payment_instrument" && i.dig("fields", "currency", "value") == "USD" }
    assert_equal false, usd["selected"]
    added = last(say("再加一张工商银行储蓄卡"))
    items = added[:payload]["cards"].first["items"]
    assert_equal 5, items.size
    assert_equal ["account", "savings"], [items.last["entity"], items.last.dig("fields", "account_type", "value")]
    assert_equal false, items.find { |i| i.dig("fields", "currency", "value") == "USD" && i["entity"] == "payment_instrument" }["selected"], "earlier edits are kept"
    confirm(added)
    assert_equal 3, @user.finance_bank_accounts.where.not(id: @bofa.id).count
    assert_equal 1, Finance::PaymentInstrument.where(user_id: @user.id).count, "only the CNY card was kept"
  end

  test "without a conversation id every request stands alone" do
    say("上个月餐饮花了多少钱？", conversation: nil)
    follow = say("交通呢？", conversation: nil, model: AsksModel)
    refute_equal "FOLLOW_UP", kind(follow)
    assert_equal 0, BillieCommand::Turn.count
  end

  test "another person's conversation id gives no access to this conversation" do
    say("上个月餐饮花了多少钱？")
    other = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    follow = say("下个月预算就按这个数的90%", user: other)
    refute_equal "FOLLOW_UP", kind(follow)
    assert_equal 0, other.finance_budgets.count
  end

  test "turns hold structured facts only and expire" do
    say("上个月餐饮花了多少钱？")
    turn = BillieCommand::Turn.where(user_id: @user.id).last
    assert_equal "ANSWER", turn.kind
    assert_equal "400.00", turn.facts["answers"].first["amount"]
    refute_includes turn.facts.to_json, "上个月"
    travel 31.minutes
    follow = say("交通呢？", model: AsksModel)
    refute_equal "FOLLOW_UP", kind(follow), "an expired conversation is not resumed"
  end
end
