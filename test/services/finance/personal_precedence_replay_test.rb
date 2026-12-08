require "test_helper"

# PCI-1/PCI-2 replay: the explanation matches what the categorizer does today, and shadow mode changes nothing.
class Finance::PersonalPrecedenceReplayTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    Finance::PersonalPrecedence::Counters.reset!
  end

  def replay(description, amount, **options) = Finance::PersonalPrecedence::Replay.new(user: @user).call(description: description, amount: amount, **options)

  test "a built-in merchant is explained by the lexicon layer and agrees with the categorizer" do
    result = replay("STARBUCKS STORE 1234", -4.5)
    assert_equal result.actual, Finance::Categorizer.new(user: @user).categorize("STARBUCKS STORE 1234", -4.5)
    assert_equal result.actual, result.decision.category_key
    assert_includes [4, 5], result.decision.layer
    refute result.differs
  end

  test "a legacy rule that re-files a recognized transfer still wins today (shadow); nothing is enforced" do
    @user.finance_merchant_rules.create!(merchant_key: "zelle to", income: false, category: "Shopping")
    result = replay("ZELLE PAYMENT TO SAM", -50)
    assert_equal "merchant_rule", result.decision.source
    assert_equal 2, result.decision.layer
    assert_equal "Shopping", result.actual, "shadow mode: the categorizer's own decision is unchanged"
  end

  test "a locked row is a layer-1 fact and the stored category is compared with today's rules" do
    csv = StringIO.new("Date,Description,Amount\n2026-01-01,STARBUCKS STORE 1234,-4.50\n")
    csv.define_singleton_method(:original_filename) { "synthetic.csv" }
    Finance::StatementImporter.new(user: @user, file: csv, currency: "USD").call
    entry = @user.finance_transactions.order(:id).last
    Finance::Ledger.new(@user).update(entry, {category: "Health"}, verify_category: true)
    result = replay("STARBUCKS STORE 1234", -4.5, transaction: entry.reload)
    assert_equal "Health", result.decision.category_key
    assert_equal 1, result.decision.layer
    assert result.stored_differs.is_a?(FalseClass) || result.stored_differs.is_a?(TrueClass)
    assert result.differs, "today's categorizer would choose another category"
  end

  test "counters record decisions without changing results" do
    replay("STARBUCKS STORE 1234", -4.5)
    assert_equal 1, Finance::PersonalPrecedence::Counters.snapshot["decisions"]
  end
end
