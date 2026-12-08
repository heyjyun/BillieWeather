require "test_helper"

# PCI-4 / shadow hook / PCI-2 Ruby explain. Flags default off; synthetic data.
class Finance::PersonalRuleBatchTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    @rows = [1, 2, 3].map { |d| import(d) }
    Finance::PersonalPrecedence::Counters.reset!
  end

  def import(day)
    csv = StringIO.new("Date,Description,Amount\n2026-01-0#{day},Zorblax Atelier,-#{day}.00\n")
    csv.define_singleton_method(:original_filename) { "synthetic.csv" }
    Finance::StatementImporter.new(user: @user, file: csv, currency: "USD").call
    @user.finance_transactions.order(:id).last
  end

  def with_env(name, value)
    old = ENV[name]
    ENV[name] = value
    yield
  ensure
    old.nil? ? ENV.delete(name) : ENV[name] = old
  end

  def remember(category = "Health") = Finance::MerchantRule.remember_batch!(user: @user, description: "Zorblax Atelier", amount: -9, category: category)

  test "flag off: the legacy sweep, no batch, no audit events" do
    result = remember
    assert_equal 3, result[:updated]
    assert_nil result[:batch_id]
    assert_equal 0, @user.finance_audit_events.where(actor: "rule").count
  end

  test "preview lists matches without writing" do
    preview = Finance::MerchantRule.preview(user: @user, description: "Zorblax Atelier", amount: -9)
    assert_equal 3, preview[:count]
    assert_equal 3, preview[:ids].size
    assert_equal ["Uncategorized"], @rows.map { |r| r.reload.category }.uniq
    assert_equal 0, @user.finance_merchant_rules.count
  end

  test "flag on: one audited batch, undo restores unchanged rows, locked and edited rows are untouched" do
    Finance::Ledger.new(@user).update(@rows[0], {category: "Groceries"}, verify_category: true)
    with_env("BILLIE_PCI_RULE_UNDO", "1") do
      result = remember
      assert_equal 2, result[:updated]
      assert result[:batch_id]
      assert_equal "Groceries", @rows[0].reload.category, "a confirmed row is never touched"
      assert_equal ["Health"], @rows[1..].map { |r| r.reload.category }.uniq
      assert_equal 2, @user.finance_audit_events.where(batch_id: result[:batch_id], actor: "rule", action: "batch_update").count
      # one row changes again before the undo: it is skipped
      Finance::Ledger.new(@user).update(@rows[2], {category: "Shopping"}, verify_category: true)
      undone = Finance::Ledger.new(@user).undo_batch(result[:batch_id])
      assert_equal({undone: 1, skipped: 1}, undone)
      assert_equal "Uncategorized", @rows[1].reload.category
      assert_equal "Groceries", @rows[0].reload.category
      assert_not_equal "rule", @rows[1].category_source, "source restored with the category"
      assert_equal "expense", @rows[1].kind
    end
  end

  test "shadow sweep records counters only and leaves the result alone" do
    with_env("BILLIE_PCI_SHADOW", "1") do
      @user.finance_merchant_rules.create!(merchant_key: "zorblax atelier", income: false, category: "Health")
      updated = Finance::Categorizer.recategorize_uncategorized!(user: @user)
      assert_equal 3, updated
      counts = Finance::PersonalPrecedence::Counters.snapshot
      assert_equal 3, counts["decisions"]
      assert_equal 0, counts["diverges"]
      refute_includes counts.keys.join, "zorblax"
    end
    Finance::PersonalPrecedence::Counters.reset!
    @rows.each { |r| r.update_columns(category: "Uncategorized") }
    Finance::Categorizer.recategorize_uncategorized!(user: @user)
    assert_empty Finance::PersonalPrecedence::Counters.snapshot, "flag off: nothing recorded"
  end

  test "Ruby explain agrees with categorize and names the layer" do
    @user.finance_merchant_rules.create!(merchant_key: "zorblax atelier", income: false, category: "Health")
    categorizer = Finance::Categorizer.new(user: @user)
    explained = categorizer.explain("Zorblax Atelier", -9)
    assert_equal categorizer.categorize("Zorblax Atelier", -9), explained[:category]
    assert_equal "learned", explained[:reason]
    assert_equal 2, explained[:layer]
    assert_match(/\Amerchant_rule:\d+\z/, explained[:source_id])
    assert_empty Finance::PersonalPrecedence::Counters.snapshot, "explain does not count as shadow"
    assert_equal "none", categorizer.explain("Qwxz Nonesuch", -9)[:reason] if categorizer.categorize("Qwxz Nonesuch", -9) == "Uncategorized"
  end
end
