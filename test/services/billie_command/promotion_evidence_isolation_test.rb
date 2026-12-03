require "test_helper"
require "support/billie_method_stub"

class BillieCommandPromotionEvidenceIsolationTest < ActiveSupport::TestCase
  include BillieMethodStub

  test "semantic answers from a different intent never count toward a candidate rule's matches" do
    definition = BillieCommand::Learning::RuleRegistry.seed_definitions.find { |item| item["rule_key"] == "spending_query" }
    candidate = BillieCommand::Rule.new(rule_key: definition.fetch("rule_key"), definition: definition, version: 1, conflicts: [])
    loaded = BillieCommand::Learning::RuleRegistry::Loaded.new(definition: definition, version: candidate.version, id: candidate.id)
    kase = BillieCommand::Evals::Corpus::Case.new(id: "synthetic_non_candidate_net_worth", text: "What's my net worth today?",
      locale: "en", family: "net_worth", expect: {"status" => "plan", "intent" => "net_worth.query"}, mutation: false, safety: false)

    parser = BillieCommand::Evals::FixtureContext.parser(rules: [loaded], locale: "en")
    parsed = parser.parse(BillieCommand::Normalizer.call(kase.text))
    assert_equal "semantic", parsed.layer
    normal = BillieCommand::Evals::Runner.new(rules: [loaded]).run(cases: [kase]).outcomes.sole
    assert_equal ["plan", "net_worth.query", true], [normal.status, normal.intent, normal.correct_intent]

    stub_method(BillieCommand::Evals::Corpus, :load, [kase]) do
      decision = BillieCommand::Evals::PromotionPolicy.offline(candidate)
      assert_equal 0, decision.evidence.fetch("matched")
      assert_nil decision.evidence.fetch("precision")
      refute decision.pass
    end
  end
end
