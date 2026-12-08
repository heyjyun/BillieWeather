require "test_helper"

# ADR-010 section 4 / PCI-5: two synthetic people with identical descriptions never share rules, knowledge,
# explanations or sync data. Synthetic data.
class Finance::PersonalClassificationIsolationTest < ActiveSupport::TestCase
  DESCRIPTION = "Zorblax Atelier"

  setup do
    @alice = create(:onboarded_user)
    @bob = create(:onboarded_user)
  end

  def import(user, day, category: nil)
    csv = StringIO.new("Date,Description,Amount\n2026-01-#{day.to_s.rjust(2, "0")},#{DESCRIPTION},-#{day}.00\n")
    csv.define_singleton_method(:original_filename) { "synthetic.csv" }
    Finance::StatementImporter.new(user: user, file: csv, currency: "USD").call
    user.finance_transactions.order(:id).last
  end

  def categorize(user) = Finance::Categorizer.new(user: user).categorize(DESCRIPTION, -5)

  test "a merchant rule applies to its owner only, in the categorizer, the replay and the sync snapshot" do
    Finance::MerchantRule.remember!(user: @alice, description: DESCRIPTION, amount: -5, category: "Health")
    assert_equal "Health", categorize(@alice)
    assert_equal "Uncategorized", categorize(@bob)

    replay = Finance::PersonalPrecedence::Replay.new(user: @bob).call(description: DESCRIPTION, amount: -5)
    assert_nil replay.decision.source_id
    assert_nil replay.decision.category_key
    owner = Finance::PersonalPrecedence::Replay.new(user: @alice).call(description: DESCRIPTION, amount: -5)
    assert_equal "Health", owner.decision.category_key
    assert_equal 2, owner.decision.layer
    assert_match(/\Amerchant_rule:\d+\z/, owner.explanation[:source_id])
    refute owner.differs

    assert_equal 1, OfficialAccountSync::Dataset.new(@alice).snapshot(["merchant_rules"]).fetch("merchant_rules").size
    assert_empty OfficialAccountSync::Dataset.new(@bob).snapshot(["merchant_rules"]).fetch("merchant_rules")
  end

  test "personal knowledge and its replay layer belong to one person" do
    tree = Finance::CategoryTree.new(@alice)
    node = tree.node("Shopping")
    now = Time.current
    entries = 3.times.map { |i| import(@alice, i + 1) }
    Finance::KnowledgeRevision.insert!({user_id: @alice.id, version: 1, match_key: "zorblax atelier", category_id: node.id, state: "active",
      source: "user_review", evidence: entries.map(&:id), created_at: now, expires_at: now + 90.days})
    @alice.update!(finance_knowledge_version: 1)

    assert_equal "Shopping", categorize(@alice)
    assert_equal "Uncategorized", categorize(@bob)
    assert_equal 3, Finance::PersonalPrecedence::Replay.new(user: @alice).call(description: DESCRIPTION, amount: -5).decision.layer
    assert_nil Finance::PersonalPrecedence::Replay.new(user: @bob).call(description: DESCRIPTION, amount: -5).decision.layer
    assert_empty Finance::Knowledge.snapshot(@bob)[:rules]
    assert_empty Finance::Knowledge.history(@bob)
  end

  test "another person's locked row is not a locked fact for this person" do
    row = import(@alice, 1)
    row.update_columns(category: "Health", user_locked_fields: ["category"], category_source: "user")
    foreign = Finance::PersonalPrecedence::Replay.new(user: @bob).call(description: DESCRIPTION, amount: -5, transaction: row)
    assert_nil foreign.decision.category_key, "a row owned by someone else is ignored"
    own = Finance::PersonalPrecedence::Replay.new(user: @alice).call(description: DESCRIPTION, amount: -5, transaction: row)
    assert_equal "Health", own.decision.category_key
    assert_equal 1, own.decision.layer
  end

  test "an explanation never carries another person's rule id" do
    Finance::MerchantRule.remember!(user: @alice, description: DESCRIPTION, amount: -5, category: "Health")
    Finance::MerchantRule.remember!(user: @bob, description: DESCRIPTION, amount: -5, category: "Groceries")
    a = Finance::PersonalPrecedence::Replay.new(user: @alice).call(description: DESCRIPTION, amount: -5)
    b = Finance::PersonalPrecedence::Replay.new(user: @bob).call(description: DESCRIPTION, amount: -5)
    assert_equal ["Health", "Groceries"], [a.decision.category_key, b.decision.category_key]
    assert_equal [@alice.id, @bob.id], [a, b].map { |r| Finance::MerchantRule.find(r.decision.source_id.split(":").last.to_i).user_id }
  end
end
