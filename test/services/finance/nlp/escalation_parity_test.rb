require "test_helper"

# Layer L4's selection policy against the fixture shared with the bench's TypeScript port (tools/nlp-bench/l4.ts,
# replayed by clients/universal/test/nlpL4.test.ts). A difference in either language fails its own test.
class Finance::Nlp::EscalationParityTest < ActiveSupport::TestCase
  FIXTURE = Rails.root.join("packages/finance-core/fixtures/nlp-l4/l4-escalation-cases.json")
  CASES = JSON.parse(File.read(FIXTURE)).fetch("cases")

  test "the fixture covers every escalation and never-escalate reason" do
    seen = CASES.map { |c| c.dig("expect", "reason").to_sym }.uniq
    assert_empty (Finance::Nlp::Escalation::ESCALATE + Finance::Nlp::Escalation::NEVER) - seen
    assert_operator CASES.size, :>=, 40
  end

  test "Escalation.decide gives every decision in the shared fixture" do
    CASES.each do |c|
      decision = Finance::Nlp::Escalation.decide(reading: c["reading"], category: c["category"], locked: c["locked"], safe_text: c["safeText"])
      expected = c["expect"]
      assert_equal [expected["escalate"], expected["reason"], expected["candidates"]], [decision.escalate, decision.reason.to_s, decision.candidates], c["id"]
    end
  end
end
