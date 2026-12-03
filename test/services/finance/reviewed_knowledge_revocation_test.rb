require "test_helper"

class Finance::ReviewedKnowledgeRevocationTest < ActiveSupport::TestCase
  Knowledge = Finance::ReviewedKnowledge
  RULE = {"merchant" => "sbux", "key" => "food", "override" => true}.freeze

  setup do
    @user = create(:onboarded_user)
    @global = Finance::LearningScope.global
    @global.update!(published_rules: [RULE], published_until: 1.week.from_now, knowledge_version: 1)
  end

  test "withdrawing a catalog decision removes elevated precedence before a new publication" do
    entry = ["sbux", "starbucks", "food"]
    decision = {"decision" => "override", "reviewed" => "2026-12-02", "reason" => "synthetic approved override"}
    stub_const(Knowledge, :CATALOG, {2 => entry + [decision]}) do
      assert_equal true, Knowledge.wire(@global).sole.fetch(:override)
    end
    stub_const(Knowledge, :CATALOG, {2 => entry}) do
      refute Knowledge.wire(@global).any? { |rule| rule[:override] }
      refute Finance::Knowledge.snapshot(@user)[:rules].any? { |rule| rule[:merchant] == "sbux" && rule[:override] }
      assert_equal "Coffee & tea", Finance::Categorizer.new(user: @user).categorize("sbux", BigDecimal("-5"))
      assert_equal [RULE], @global.reload.published_rules, "the read must honor withdrawal before any storage rewrite"
    end
  end

  test "rollback to zero clears publication even when the current override cannot pass review" do
    invalid = {"decision" => "override", "reviewed" => "2026-02-30", "reason" => "synthetic invalid date"}
    stub_const(Knowledge, :CATALOG, {2 => ["sbux", "starbucks", "food", invalid]}) do
      assert_raises(ArgumentError) { Knowledge.validated_rules([2]) }
      Finance::LearningOrchestrator.rollback(@global, 0, @user)
      assert_empty @global.reload.published_rules
      assert_equal 2, @global.knowledge_version
      run = @global.runs.find_by!(status: "rolled_back", knowledge_version: 2)
      assert_equal 0, run.statistics.fetch("restored_through")
      assert_equal @user.id, run.actor_id
    end
  end
end
