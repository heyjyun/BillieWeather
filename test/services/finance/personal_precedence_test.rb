require "test_helper"

# Shared fixture with finance-core (packages/finance-core/test/personalClassification/precedence.test.ts). Synthetic.
class Finance::PersonalPrecedenceTest < ActiveSupport::TestCase
  CASES = JSON.parse(Rails.root.join("packages/finance-core/fixtures/precedence-guard-cases.json").read).fetch("cases")

  def check(expected, actual) = expected.nil? ? assert_nil(actual) : assert_equal(expected, actual)

  CASES.each do |c|
    test c["name"] do
      decision = Finance::PersonalPrecedence.resolve(c["candidates"], c["invariants"], direction: c["direction"])
      expected = c["expect"]
      check expected["category_key"], decision.category_key
      check expected["layer"], decision.layer
      check expected["source_id"], decision.source_id
      check expected["invariant"], decision.invariant
      assert_equal expected["skipped"].map { |s| s.transform_keys(&:to_sym) }, decision.skipped
      assert_equal expected["proposals"], decision.proposals
      assert_equal expected["kind_class"], decision.kind_class if expected["kind_class"]
    end
  end

  test "the gate is off by default and shadow never changes the actual result" do
    refute Finance::PersonalPrecedence.enforce?
    refute Finance::PersonalPrecedence.explanations?
    Finance::PersonalPrecedence::Counters.reset!
    cands = [{layer: 3, category_key: "Dining", kind_class: "expense"}, {layer: 4, category_key: "Transfers", kind_class: "transfer"}]
    decision = Finance::PersonalPrecedence.shadow(cands, {}, actual_key: "Dining")
    assert_equal "Transfers", decision.category_key
    counts = Finance::PersonalPrecedence::Counters.snapshot
    assert_equal 1, counts["skipped.guard"]
    assert_equal 1, counts["diverges"]
  end
end
