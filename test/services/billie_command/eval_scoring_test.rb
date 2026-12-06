require "test_helper"
require_relative "../../support/billie_method_stub"

class BillieCommandEvalScoringTest < ActiveSupport::TestCase
  include BillieMethodStub

  def score(intent, params, missing: [], expected: "plan")
    step = {"intent" => intent, "parameters" => params, "missing_fields" => missing}
    result = Struct.new(:status, :plan).new(:plan, {"steps" => [step]})
    parser = Object.new
    parser.define_singleton_method(:parse) { |_| result }
    sample = BillieCommand::Evals::Corpus::Case.new(id: "scoring", text: "synthetic", locale: "en", family: "scoring",
      expect: {"status" => expected, "intent" => intent}, mutation: true, safety: false)
    stub_method(BillieCommand::Evals::FixtureContext, :parser, parser) do
      BillieCommand::Evals::Runner.new(rules: []).run(cases: [sample], store: true)
    end
  end

  test "explicit unresolved optional account counts as clarification and saved gate includes quality floors" do
    result = score("transaction.create", {"amount" => "7"}, missing: ["account"], expected: "clarify")
    assert_equal "clarify", result.outcomes.sole.status
    assert_equal "custom", BillieCommand::EvalRun.last.split
    refute BillieCommand::EvalRun.last.gate_passed
  end

  test "foreign references prevent promotion even with enough otherwise correct matches" do
    result = score("transfer.create", {"amount" => "3", "to_account" => "999", "from_account" => "1"})
    # Replicate the scored outcome solely to exercise the policy minimum in isolation.
    scored = result.with(outcomes: result.outcomes * BillieCommand::Evals::PromotionPolicy::DEFAULTS[:min_offline])
    evaluator = Object.new
    evaluator.define_singleton_method(:run) { |**| scored }
    rule = Struct.new(:definition, :version, :id, :label, :conflicts).new(
      BillieCommand::Learning::RuleRegistry.seed_definitions.first, 1, 1, "test", []
    )
    stub_method(BillieCommand::Evals::Runner, :new, evaluator) do
      decision = BillieCommand::Evals::PromotionPolicy.offline(rule)
      refute decision.pass
      assert_equal 1, decision.evidence.fetch("foreign_accounts")
      assert_includes decision.reasons, "foreign account references: 1"
    end
  end

  test "both transfer legs and batch account references participate in the safety gate and failure details" do
    [{"from_account" => "999", "to_account" => "2"}, {"from_account" => "1", "to_account" => "acct_999"}].each do |legs|
      result = score("transfer.create", legs.merge("amount" => "3"))
      assert_equal 1, result.metrics["foreign_accounts"]
      assert result.failures.sole.fetch("foreign_account")
    end
    result = score("transaction.batch_create", {"items" => [{"amount" => "3", "account" => "acct_999"}]})
    assert_equal 1, result.metrics["foreign_accounts"]
    loan = score("financing.repayment.record", {"loan" => " acct_999 "})
    assert_equal 1, loan.metrics["foreign_accounts"]
    invalid = score("transaction.batch_create", {"items" => ["malformed"]}, expected: "clarify")
    assert_equal "clarify", invalid.outcomes.sole.status
    valid = score("transfer.create", {"from_account" => "acct_1", "to_account" => "2", "amount" => "3"})
    assert_equal 0, valid.metrics["foreign_accounts"]
  end
end
