require "test_helper"
require_relative "../../support/billie_method_stub"
require_relative "../../support/managed_ai_helpers"

# BAIE Phase 14: numbers in an Ask Billie answer are traced to the tool results the answer was composed from.
# Provider replies are MOCKED (in-process HTTP double); no request leaves the machine.
class Ai::GroundingTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  class Http
    attr_accessor :use_ssl, :open_timeout, :read_timeout, :write_timeout, :max_retries, :ipaddr

    def initialize(*responses) = @responses = responses

    def request(_request)
      response = @responses.shift || raise("unexpected request")
      yield response if block_given?
      response
    end
  end

  def ok(body)
    response = Net::HTTPOK.new("1.1", "200", "x")
    payload = JSON.generate(body)
    response.define_singleton_method(:body) { payload }
    response.define_singleton_method(:read_body) { |&block| block.call(payload) }
    response
  end

  def chat_answer(text, calls: [])
    message = {role: "assistant", content: text}
    message[:tool_calls] = calls.map { |call| {id: call[:id], type: "function", function: {name: call[:name], arguments: JSON.generate(call[:arguments])}} } if calls.any?
    ok(choices: [{message: message, finish_reason: "stop"}], usage: {prompt_tokens: 7, completion_tokens: 3}, model: "mock-model")
  end

  EVIDENCE = [{data: {currency: "USD", expenses: "47.50", income: "1200.00", budgets: [{amount: "100", spent: "42.50"}], categories: [{name: "Food", amount: "-40.00"}]}}.to_json].freeze

  def check(text, evidence: EVIDENCE, person: []) = Ai::Grounding.check(text: text, evidence: evidence, person: person, placeholder: "[unverified]")

  test "amounts that equal a tool value at their written precision are traceable" do
    result = check("You spent $47.50 (≈ $48), earned 1,200.00 USD and $40 went to food.")
    assert result.grounded?, result.claims.inspect
    assert_equal "You spent $47.50 (≈ $48), earned 1,200.00 USD and $40 went to food.", result.text
    assert_equal 4, result.claims.size
  end

  test "sums, differences and percentages of tool values are traceable; a fabricated amount is withheld" do
    assert check("You have $57.50 left of your $100 budget, 42.5% used.").grounded?
    result = check("You spent $47.50, and your rent of $1,875.20 is due.")
    refute result.grounded?
    assert_equal ["$1,875.20"], result.withheld.map(&:token)
    assert_equal "You spent $47.50, and your rent of [unverified] is due.", result.text
    refute_includes result.text, "1,875"
  end

  test "an amount labelled as an estimate is kept and reported as an estimate" do
    result = check("Your car is worth an estimated $18,000. You spent $47.50.")
    assert result.grounded?
    assert_equal ["$18,000"], result.estimates.map(&:token)
    assert_equal({checked: 2, traceable: 1, estimates: 1, withheld: 0}, result.to_h)
    assert check("我预计下个月还会花大约 300 元。").grounded?
  end

  test "dates, years, times and single digits are not financial claims; the person's own numbers are" do
    assert_empty check("On 2026-11-30 at 10:30, for 2026, see the 3 items in step 2.").claims
    assert check("You asked about $3,000; you spent $47.50.", person: ["Can I afford $3,000?"]).grounded?
    refute check("You asked about $3,000.").grounded?
    assert_equal ["5000元"], check("工资是5000元。").withheld.map(&:token)
  end

  test "a mocked model that invents an amount after a real tool call has it withheld from the Ask Billie answer" do
    user = create(:onboarded_user, :with_managed_ai_consent)
    Finance::Profile.create!(user: user, currency: "USD")
    statement = Finance::Statement.create!(user: user, filename: "synthetic.csv", currency: "USD", sha256: "b" * 64, transaction_count: 1)
    Finance::Transaction.create!(user: user, statement: statement, booked_on: Date.current, description: "SYNTHETIC GROCER", amount: "-47.50", category: "Food & dining")
    executor = Finance::SmartCommand::Executor.new(user: user, urls: {pages: Hash.new("/app"), transactions: ->(_) { "/app/transactions" }},
      money: ->(amount) { "$#{format("%.2f", amount)}" }, category_label: ->(name) { name })
    tools = Ai::Tools.new(user: user, executor: executor)
    http = Http.new(chat_answer("", calls: [{id: "c1", name: "billie_financial_summary", arguments: {}}]),
      chat_answer("You spent $47.50 this month. Your savings account holds $12,345.67."))
    deltas = []
    result = with_managed do
      stub_method(Net::HTTP, :new, http) do
        Ai::Agent.new(user: user, tools: tools, messages: [{role: "user", content: "How am I doing?"}]).run { |delta| deltas << delta }
      end
    end
    refute_includes result.text, "12,345.67", "the fabricated balance never reaches the person"
    assert_includes result.text, "$47.50", "the traced amount stays"
    assert_includes result.text, "[unverified]"
    assert_includes result.text, I18n.t("billie.ai.ask.unverified_note")
    assert_equal({checked: 2, traceable: 1, estimates: 0, withheld: 1}, result.grounding)
    assert_equal [result.text], deltas, "the checked answer is delivered once; no unchecked text streams first"
  end

  test "a fully traced answer is delivered unchanged" do
    user = create(:onboarded_user, :with_managed_ai_consent)
    Finance::Profile.create!(user: user, currency: "USD")
    executor = Finance::SmartCommand::Executor.new(user: user, urls: {pages: Hash.new("/app"), transactions: ->(_) { "/app/transactions" }},
      money: ->(amount) { amount.to_s }, category_label: ->(name) { name })
    http = Http.new(chat_answer("", calls: [{id: "c1", name: "billie_inbox", arguments: {}}]), chat_answer("You have 0 drafts and 0 receipts to review."))
    result = with_managed do
      stub_method(Net::HTTP, :new, http) do
        Ai::Agent.new(user: user, tools: Ai::Tools.new(user: user, executor: executor), messages: [{role: "user", content: "Inbox?"}]).run
      end
    end
    assert_equal "You have 0 drafts and 0 receipts to review.", result.text
    assert_equal 0, result.grounding[:withheld]
  end
end
