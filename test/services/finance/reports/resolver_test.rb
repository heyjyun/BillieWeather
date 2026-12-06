require "test_helper"
require_relative "../../../support/billie_method_stub"

# Server-side report resolution with a MOCKED BAIE gateway: no provider is ever contacted.
class FinanceReportsResolverTest < ActiveSupport::TestCase
  include BillieMethodStub

  FakeResponse = Struct.new(:text) { def completed? = true }
  FakeExecution = Struct.new(:response)

  class FakeGateway
    attr_reader :requests
    def initialize(plan) = (@plan = plan
                            @requests = [])

    def complete(user:, request:)
      @requests << request
      FakeExecution.new(FakeResponse.new(@plan.is_a?(String) ? @plan : @plan.to_json))
    end
  end

  setup { @user = create(:user) }

  def resolve(text, plan: nil, available: true)
    gateway = FakeGateway.new(plan || {})
    outcome = stub_method(Ai::Router, :available?, available) { Finance::Reports::Resolver.new(user: @user, text: text, gateway: gateway).call }
    [outcome, gateway]
  end

  test "an exact template keyword is Level 0 without any model call" do
    outcome, gateway = resolve("Spending Breakdown")
    assert_equal 0, outcome.level
    assert_equal "spending_breakdown", outcome.definition.dig("template", "id")
    assert_empty gateway.requests
  end

  test "Level 2 turns a registry-only plan into a validated definition; the prompt carries no records" do
    plan = {"title" => "Weekend dining", "period" => "last_3_months", "comparison" => "previous_period", "unsupported" => nil,
            "blocks" => [{"kind" => "chart", "title" => "Dining by week", "section" => nil, "metrics" => ["total_spending"],
                          "dimensions" => [{"id" => "date", "granularity" => "week", "level" => nil}], "visualization" => "line"},
              {"kind" => "section", "title" => "", "section" => "data_quality", "metrics" => [], "dimensions" => [], "visualization" => nil}]}
    outcome, gateway = resolve("how did my weekend restaurant habit evolve", plan: plan)
    assert_equal 2, outcome.level
    assert Finance::Reports::DefinitionValidator.call(outcome.definition).ok?
    assert_equal({"kind" => "ai", "level" => 2}, outcome.definition["origin"])
    assert_equal "line", outcome.definition["blocks"].first.dig("visualization", "type")
    request = gateway.requests.sole
    assert_equal Ai::Tasks::COMMAND, request.task
    assert_equal [{role: "user", content: "how did my weekend restaurant habit evolve"}], request.messages
    assert_includes request.instructions, "total_spending"
  end

  test "an incompatible block is dropped deterministically; nothing usable left is Level 3" do
    bad = {"kind" => "chart", "title" => "x", "section" => nil, "metrics" => ["net_worth"], "dimensions" => [{"id" => "tag", "granularity" => nil, "level" => nil}], "visualization" => "pie"}
    good = {"kind" => "table", "title" => "By tag", "section" => nil, "metrics" => ["total_spending"], "dimensions" => [{"id" => "tag", "granularity" => nil, "level" => nil}], "visualization" => nil}
    outcome, = resolve("tags report please", plan: {"title" => "T", "period" => "last_month", "comparison" => "none", "unsupported" => nil, "blocks" => [bad, good]})
    assert_equal 2, outcome.level
    assert_equal ["table"], outcome.definition["blocks"].map { |b| b["type"] }
    outcome, = resolve("only a pie of net worth by tag", plan: {"title" => "T", "period" => "last_month", "comparison" => "none", "unsupported" => nil, "blocks" => [bad]})
    assert_equal 3, outcome.level
  end

  test "an unsupported capability is Level 3 and recorded as an improvement candidate without the text" do
    outcome, = resolve("show my stock portfolio returns", plan: {"title" => "", "period" => "last_year", "comparison" => "none", "blocks" => [], "unsupported" => "stock_returns"})
    assert_equal 3, outcome.level
    assert_equal "stock_returns", outcome.explanation.dig("params", "capability")
    signal = Finance::ReportSignal.for_user(@user).last
    assert_equal ["unsupported_request", "stock_returns", 3], [signal.signal, signal.capability, signal.level]
    assert_match(/\A\h{64}\z/, signal.request_fingerprint)
    refute_includes signal.attributes.values.map(&:to_s).join, "portfolio"
  end

  test "AI unavailable or malformed output never raises" do
    outcome, gateway = resolve("something new", available: false)
    assert_equal [2, nil, "reports.resolve.ai_unavailable"], [outcome.level, outcome.definition, outcome.explanation["key"]]
    assert_empty gateway.requests
    outcome, = resolve("something new", plan: "not json")
    assert_equal 3, outcome.level
  end
end
