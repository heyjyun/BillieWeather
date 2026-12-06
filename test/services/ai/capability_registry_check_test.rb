require "test_helper"
require Rails.root.join("test/support/managed_ai_helpers").to_s

# Regression: the per-target preflight must accept the categorize task's schema on the constrained-choice decision
# family (as Requirements.for_request and tier_refusal do), while still refusing a json schema there.
class Ai::CapabilityRegistryCheckTest < ActiveSupport::TestCase
  include ManagedAiHelpers

  def request(task, schema: {name: "billie_categories", schema: {type: "object"}})
    Ai::Request.new(task: task, max_output_tokens: 800, timeout: 45, instructions: "x",
      messages: [{role: "user", content: "coffee"}], schema: schema)
  end

  test "categorize with its choice schema passes on the decision family" do
    with_managed do
      assert_equal [true, nil], Ai::CapabilityRegistry.check(provider: "gemini_decisions", model: ManagedAiHelpers::MODELS["S1"],
        request: request(Ai::Tasks::CATEGORIZE), stream: false, require_tools: false)
    end
  end

  test "any other schema task is still refused on the categorize-only decision interface" do
    with_managed do
      ok, reason = Ai::CapabilityRegistry.check(provider: "gemini_decisions", model: ManagedAiHelpers::MODELS["S1"],
        request: request(Ai::Tasks::INSIGHTS), stream: false, require_tools: false)
      refute ok
      assert_includes %i[task structured_output], reason
    end
  end
end
