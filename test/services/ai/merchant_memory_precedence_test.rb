require "test_helper"

class AiMerchantMemoryPrecedenceTest < ActiveSupport::TestCase
  test "a private merchant correction and its rejection keep the public rule from resurfacing for that owner" do
    owner = create(:onboarded_user)
    other = create(:onboarded_user)
    tree = Finance::CategoryTree.new(owner)
    Finance::Category.ensure_seeded!(other)
    public_node = tree.nodes.find { |node| node.key == "food" }
    private_node = tree.nodes.find { |node| node.key == "shopping" }
    Finance::LearningScope.global.update!(knowledge_version: 1, published_until: 1.week.from_now,
      published_rules: [{"merchant" => "sbux", "key" => "food"}])

    account = owner.finance_bank_accounts.create!(name: "Cash", manual: true, account_type: "checking", currency: "USD")
    evidence = 3.times.map do |day|
      owner.finance_transactions.create!(entry_origin: "manual", bank_account: account, booked_on: Date.current - day,
        amount: "-2.00", description: "sbux", original_description: "sbux", kind: "expense", category: private_node.name, category_source: "user", user_locked_fields: ["category"])
    end
    owner.update!(finance_knowledge_version: 1)
    Finance::Knowledge.history(owner).create!(version: 1, match_key: "sbux", category_id: private_node.id, state: "active",
      source: "evaluation", evidence: evidence.map(&:id), expires_at: 1.day.from_now)
    owner_tools = tools_for(owner)
    other_tools = tools_for(other)
    assert_includes owner_tools.definitions.pluck(:name), "billie_memory"
    personal = merchant_memory(owner_tools)
    assert_equal "verified_personal_knowledge", personal[:source]
    assert_equal [private_node.name], personal.fetch(:matches).pluck(:category)

    travel 2.days do
      assert_equal({source: "unknown", matches: []}, merchant_memory(owner_tools))
      assert_equal "published_financial_knowledge", merchant_memory(other_tools)[:source]
    end
    evidence.first.update!(category: public_node.name)
    # The next lookup rechecks current evidence even before the correction worker appends its next revision.
    assert_equal "active", Finance::Knowledge.head(owner, "sbux").state
    assert_equal({source: "unknown", matches: []}, merchant_memory(owner_tools))
    assert_equal "published_financial_knowledge", merchant_memory(other_tools)[:source]
    Finance::Knowledge.review(owner, evidence.first, tree, correction_only: true)
    assert_equal "candidate", Finance::Knowledge.head(owner, "sbux").state
    assert_equal({source: "unknown", matches: []}, merchant_memory(owner_tools))
    Finance::Knowledge.reject_candidate(owner, "sbux")
    assert_equal "revoked", Finance::Knowledge.head(owner, "sbux").state
    assert_equal({source: "unknown", matches: []}, merchant_memory(owner_tools))

    public_result = merchant_memory(other_tools)
    assert_equal "published_financial_knowledge", public_result[:source]
    assert_equal [public_node.name], public_result.fetch(:matches).pluck(:category)
  end

  private

  def tools_for(user)
    executor = Finance::SmartCommand::Executor.new(user: user, urls: {}, money: ->(value) { value.to_s }, category_label: ->(name) { name })
    Ai::Tools.new(user: user, executor: executor, read_only: true)
  end

  def merchant_memory(tools)
    tools.call("billie_memory", {"merchant" => "SBUX"}).fetch(:data)
  end
end
