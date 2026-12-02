require "test_helper"
require_relative "conversation_test"

# Conversation lifecycle and the budget follow-up audit (docs/architecture/nl-intelligence-engine.md §Conversation):
# configurable TTL, scheduled deletion of expired turns, explicit reset, tenant isolation, superseded previews under
# concurrency, and proof that deleted financial information cannot come back through conversation context. System 2 is
# a MOCK: NoModel fails the test if called; AsksModel answers with a clarification and no provider call.
class BillieCommandConversationLifecycleTest < ActiveSupport::TestCase
  REGRESSION = BillieCommandConversationTest::REGRESSION
  URLS = BillieCommandConversationTest::URLS
  NoModel = BillieCommandConversationTest::NoModel
  AsksModel = BillieCommandConversationTest::AsksModel

  setup do
    travel_to Time.zone.local(2026, 12, 2, 10)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @bofa = @user.finance_bank_accounts.create!(manual: true, name: "BofA Checking", account_type: "checking", currency: "USD")
    ledger = Finance::Ledger.new(@user)
    ledger.create(kind: "expense", amount: "300", account_id: @bofa.id, booked_on: "2026-11-15", description: "Dinner", category: "Food & dining")
    ledger.create(kind: "expense", amount: "100", account_id: @bofa.id, booked_on: "2026-11-20", description: "Starbucks", category: "Food & dining")
    ledger.create(kind: "expense", amount: "200", account_id: @bofa.id, booked_on: "2026-03-02", description: "Dinner", category: "Food & dining")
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
  def question(g) = g.events.log.find { |e| e[:event] == "command.clarification_required" }&.dig(:params, :question)

  # ------------------------------------------------------------------ budget follow-up audit

  test "budget follow-up keeps the answer's category, book currency and month, shows its basis, and says it applies every month" do
    say("上个月餐饮花了多少钱？")
    event = last(say("下个月预算就按这个数的90%"))
    assert_equal "command.confirmation_required", event[:event], event.inspect
    card = event[:payload]["cards"].first
    assert_equal ["budget.create", "month", "USD", "360.00"], [card["intent"], card["period"], card["currency"], card["changes"].first["after"]]
    assert_equal({"source" => "conversation", "metric" => "spending", "amount" => "400.00", "currency" => "USD", "category" => "Food & dining", "factor_percent" => "90.0",
                  "applies" => "every_month", "period" => {"preset" => "last_month", "from" => "2026-11-01", "to" => "2026-11-30"}}, card["basis"])
  end

  test "an existing budget for that category and month is updated, not duplicated" do
    @user.finance_budgets.create!(period: "month", category: "Food & dining", amount: 500)
    say("上个月餐饮花了多少钱？")
    event = last(say("下个月预算就按这个数的90%"))
    card = event[:payload]["cards"].first
    assert_equal ["budget.update", "500.00", "360.00"], [card["intent"], card["changes"].first["before"], card["changes"].first["after"]]
    BillieCommand::Gateway.new(user: @user, urls: URLS).confirm(event[:execution_id], event[:payload]["token"])
    assert_equal [BigDecimal("360")], @user.finance_budgets.where(category: "Food & dining").pluck(:amount)
  end

  test "a yearly answer is not silently used as a monthly budget; a yearly budget from it is fine" do
    say("今年餐饮花了多少钱？")
    asked = say("下个月预算就按这个数的90%")
    assert_equal "budget_basis_period", question(asked)
    assert_equal 0, @user.finance_budgets.count
    yearly = last(say("年度预算就按这个数"))
    card = yearly[:payload]["cards"].first
    assert_equal ["year", "600.00", "every_year"], [card["period"], card["changes"].first["after"], card.dig("basis", "applies")]
  end

  test "an answer filtered by merchant text is not turned into a whole-category budget" do
    # A spending answer narrowed by merchant text (SpendingQuery's `query`), as Store.answer_facts records it.
    facts = BillieCommand::Conversation::Store.answer_facts({intent: "spending.query", metric: "spending", query: "Zelkova", amount: "80.00", currency: "USD",
      period: {preset: "last_month", from: "2026-11-01", to: "2026-11-30"}})
    assert_equal true, facts["filtered"]
    refute_includes facts.to_json, "Zelkova", "the merchant text itself is not kept"
    BillieCommand::Turn.create!(user_id: @user.id, conversation_id: @conversation, position: 1, kind: "ANSWER", expires_at: 10.minutes.from_now,
      facts: {"answers" => [facts], "epoch" => BillieCommand::Turn.epoch_for(@user.id)})
    assert_equal "budget_basis_filtered", question(say("预算就按这个数"))
  end

  test "the newest answer is the one meant: when it is incomplete, ask instead of using an older amount" do
    say("上个月餐饮花了多少钱？")
    eur = @user.finance_bank_accounts.create!(manual: true, name: "Paris", account_type: "checking", currency: "EUR")
    Finance::Ledger.new(@user).create(kind: "expense", amount: "50", account_id: eur.id, booked_on: "2026-11-25", description: "Bistro", category: "Transport")
    unvalued = last(say("上个月交通花了多少钱？"))
    assert_nil unvalued[:payload][:cards].first[:amount], "a total with an unvalued foreign row has no amount"
    assert_equal "budget_basis_incomplete", question(say("下个月预算就按这个数"))
  end

  test "an answer in another currency than the book's is asked about, not relabelled" do
    say("上个月餐饮花了多少钱？")
    Finance::Fx::Preferences.new(@user).update!(base_currency: "EUR")
    assert_equal "budget_basis_currency", question(say("下个月预算就按这个数的90%"))
  end

  # ------------------------------------------------------------------ lifecycle

  test "the TTL is a configurable policy, clamped to a sane range" do
    assert_equal 30.minutes, BillieCommand::Turn.ttl(env: {})
    assert_equal 90.minutes, BillieCommand::Turn.ttl(env: {"BILLIE_COMMAND_CONVERSATION_TTL_MINUTES" => "90"})
    assert_equal 1.minute, BillieCommand::Turn.ttl(env: {"BILLIE_COMMAND_CONVERSATION_TTL_MINUTES" => "0"})
    assert_equal 1440.minutes, BillieCommand::Turn.ttl(env: {"BILLIE_COMMAND_CONVERSATION_TTL_MINUTES" => "99999"})
    assert_equal 30.minutes, BillieCommand::Turn.ttl(env: {"BILLIE_COMMAND_CONVERSATION_TTL_MINUTES" => "soon"})
  end

  test "expired turns are pruned on the person's next request and by the daily retention job; live ones stay" do
    say("上个月餐饮花了多少钱？")
    other = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    say("上个月餐饮花了多少钱？", user: other, conversation: SecureRandom.uuid)
    travel 31.minutes
    live = SecureRandom.uuid
    say("上个月餐饮花了多少钱？", conversation: live)
    assert_equal [live], BillieCommand::Turn.where(user_id: @user.id).pluck(:conversation_id), "pruned on write"
    assert_equal 1, BillieCommand::Turn.where(user_id: other.id).count, "nobody wrote for the other person yet"
    result = BillieCommand::Observability::Retention.call
    assert_equal 1, result[:counts].with_indifferent_access[:conversation_turns_deleted]
    assert_equal 0, BillieCommand::Turn.where(user_id: other.id).count
    assert_equal [live], BillieCommand::Turn.where(user_id: @user.id).pluck(:conversation_id)
  end

  test "an explicit reset forgets the conversation and cancels the preview it left awaiting confirmation" do
    pending = last(say(REGRESSION, page: "accounts"))
    result = BillieCommand::Conversation::Store.new(@user, @conversation).reset!
    assert_equal({turns_deleted: 1, previews_cancelled: 1}, result)
    assert_equal "cancelled", BillieCommand::CommandExecution.find(pending[:execution_id]).status
    follow = say("可用额度改成10万", model: AsksModel)
    refute_equal "FOLLOW_UP", kind(follow)
    assert_equal "command.failed", BillieCommand::Gateway.new(user: @user, urls: URLS).tap { |g| g.confirm(pending[:execution_id], pending[:payload]["token"]) }.events.log.last[:event]
  end

  test "a reset by another person changes nothing in this conversation" do
    say("上个月餐饮花了多少钱？")
    other = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    assert_equal({turns_deleted: 0, previews_cancelled: 0}, BillieCommand::Conversation::Store.new(other, @conversation).reset!)
    assert_equal "FOLLOW_UP", kind(say("交通呢？"))
  end

  test "after 'Delete my financial data' nothing said before it can be recovered through the conversation" do
    say("上个月餐饮花了多少钱？")
    Finance::DataDeletion.call(user: @user)
    follow = say("下个月预算就按这个数的90%", model: AsksModel)
    refute_equal "FOLLOW_UP", kind(follow)
    refute_includes follow.events.log.to_json, "400.00"
    assert_equal 0, @user.finance_budgets.count
    assert_empty BillieCommand::Conversation::Store.new(@user, @conversation).turns.select { |t| t.facts.to_json.include?("400.00") }, "a row from before the deletion is never read"
  end

  # Two requests editing the same preview at once: whichever loses the row lock is refused, so there is never a second
  # preview built from a plan that was already replaced or confirmed.
  module StalePending
    mattr_accessor :stale
    def pending = StalePending.stale || super
  end

  test "an edit racing a confirmation of the same preview is refused, not turned into a second preview" do
    first = last(say(REGRESSION, page: "accounts"))
    execution = BillieCommand::CommandExecution.find(first[:execution_id])
    pending_facts = {"execution_id" => execution.id, "intent" => "account.create_batch"}
    BillieCommand::CommandExecution.where(id: execution.id).update_all(status: "executing")
    BillieCommand::Conversation::Store.prepend(StalePending) unless BillieCommand::Conversation::Store <= StalePending
    StalePending.stale = [pending_facts, execution]
    refused = last(say("可用额度改成10万"))
    assert_equal ["command.failed", "preview_superseded"], [refused[:event], refused.dig(:params, :code)]
    assert_equal 1, BillieCommand::CommandExecution.where(user_id: @user.id).count
  ensure
    StalePending.stale = nil
  end

  test "concurrent turns of one conversation both get recorded" do
    store = BillieCommand::Conversation::Store.new(@user, @conversation)
    BillieCommand::Turn.create!(user_id: @user.id, conversation_id: @conversation, position: 1, kind: "ANSWER", facts: {"epoch" => BillieCommand::Turn.epoch_for(@user.id)}, expires_at: 10.minutes.from_now)
    racing = Module.new do
      def scope
        relation = super
        relation.define_singleton_method(:maximum) { |*| 0 } unless @raced
        @raced = true
        relation
      end
    end
    store.singleton_class.prepend(racing)
    assert store.record!(request: nil, kind: "ANSWER", facts: {})
    assert_equal [1, 2], BillieCommand::Turn.where(user_id: @user.id).order(:position).pluck(:position)
  end
end
