require "test_helper"

class Finance::TagRuleApplierTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @tag = Finance::Tag.create!(user: @user, name: "Study")
  end

  def transaction(description, amount, category: "Uncategorized", **attrs)
    Finance::Transaction.create!(user: @user, booked_on: "2026-12-05", description: description, original_description: description,
      amount: amount, category: category, entry_origin: "manual", **attrs)
  end

  test "manual create and edit apply standing rules while explicit removals survive later writes" do
    bank = Finance::BankAccount.create!(user: @user, manual: true, name: "Operating", currency: "USD", account_type: "checking")
    rule = Finance::TagRule.create!(user: @user, tag: @tag, category: "Food & dining")
    ledger = Finance::Ledger.new(@user)
    facts = {kind: "expense", account_id: bank.id, booked_on: Date.current, amount: 5}
    first = ledger.create(**facts, description: "Starbucks", category: "Food & dining")
    assert_equal [@tag.id], first.tag_ids
    other = ledger.create(**facts, description: "Grocer")
    assert_empty other.tag_ids
    assert_equal [@tag.id], ledger.update(other, category: "Food & dining").tag_ids
    assert_empty ledger.update(first, tag_ids: []).tag_ids
    assert Finance::TagRuleSuppression.exists?(transaction_id: first.id, tag_rule_id: rule.id)
    assert_empty ledger.update(first, note: "Reviewed").tag_ids
  end

  test "applies a merchant rule to matching transactions and audits one undoable batch" do
    a = transaction("Starbucks", "-6.50")
    b = transaction("STARBUCKS #4821", "-4.25")
    other = transaction("Whole Foods", "-12.00")
    rule = Finance::TagRule.create!(user: @user, tag: @tag, merchant_key: "starbucks")

    result = Finance::TagRuleApplier.apply!(user: @user)
    assert_equal 2, result[:applied]
    assert result[:batch_id]
    assert_equal [a.id, b.id].sort, Finance::TransactionTag.where(tag_id: @tag.id).pluck(:transaction_id).sort
    refute Finance::TransactionTag.exists?(tag_id: @tag.id, transaction_id: other.id)

    events = Finance::AuditEvent.where(batch_id: result[:batch_id])
    assert_equal 2, events.count
    assert_equal ["rule"], events.pluck(:actor).uniq
    assert_equal ["batch_update"], events.pluck(:action).uniq

    undo = Finance::Ledger.new(@user).undo_batch(result[:batch_id])
    assert_equal 2, undo[:undone]
    assert_equal 0, Finance::TransactionTag.where(tag_id: @tag.id).count
    assert rule.persisted? # the rule itself is untouched by undoing one of its applications
  end

  test "never re-tags a transaction that already has the tag" do
    entry = transaction("Starbucks", "-6.50")
    Finance::TransactionTag.create!(transaction_id: entry.id, tag_id: @tag.id)
    Finance::TagRule.create!(user: @user, tag: @tag, merchant_key: "starbucks")

    result = Finance::TagRuleApplier.apply!(user: @user)
    assert_equal 0, result[:applied]
    assert_nil result[:batch_id]
  end

  test "a category condition matches on the transaction's current category" do
    pets = Finance::Category.create_for!(@user, name: "Pets", kind: "expense")
    matching = transaction("Petco", "-40.00", category: pets.name)
    other = transaction("Random", "-5.00", category: "Uncategorized")
    Finance::TagRule.create!(user: @user, tag: @tag, category: pets.name)

    result = Finance::TagRuleApplier.apply!(user: @user)
    assert_equal 1, result[:applied]
    assert Finance::TransactionTag.exists?(tag_id: @tag.id, transaction_id: matching.id)
    refute Finance::TransactionTag.exists?(tag_id: @tag.id, transaction_id: other.id)
  end

  test "an explicit suppression stops this specific rule from re-tagging this specific transaction" do
    entry = transaction("Starbucks", "-6.50")
    rule = Finance::TagRule.create!(user: @user, tag: @tag, merchant_key: "starbucks")
    Finance::TagRuleApplier.apply!(user: @user)
    assert Finance::TransactionTag.exists?(tag_id: @tag.id, transaction_id: entry.id)

    Finance::TransactionTag.where(tag_id: @tag.id, transaction_id: entry.id).delete_all
    Finance::TagRuleApplier.suppress!(user: @user, transaction: entry, tag_id: @tag.id)

    result = Finance::TagRuleApplier.apply!(user: @user)
    assert_equal 0, result[:applied]
    refute Finance::TransactionTag.exists?(tag_id: @tag.id, transaction_id: entry.id)
    assert Finance::TagRuleSuppression.exists?(tag_rule_id: rule.id, transaction_id: entry.id)
  end

  test "suppressing one rule's tag does not stop a different rule that produces the same tag" do
    entry = transaction("Starbucks", "-6.50")
    rule_a = Finance::TagRule.create!(user: @user, tag: @tag, merchant_key: "starbucks")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    entry.update!(bank_account: account)
    rule_b = Finance::TagRule.create!(user: @user, tag: @tag, bank_account_id: account.id)

    Finance::TagRuleApplier.suppress!(user: @user, transaction: entry, tag_id: @tag.id)
    assert Finance::TagRuleSuppression.exists?(tag_rule_id: rule_a.id, transaction_id: entry.id)
    assert Finance::TagRuleSuppression.exists?(tag_rule_id: rule_b.id, transaction_id: entry.id)

    # Deleting rule_a's suppression (simulating rule_a being edited/reset) leaves rule_b's suppression
    # untouched, and rule_b alone still re-applies the tag — suppression is per (rule, transaction).
    Finance::TagRuleSuppression.where(tag_rule_id: rule_a.id).delete_all
    rule_b.destroy!
    result = Finance::TagRuleApplier.apply!(user: @user)
    assert_equal 1, result[:applied]
    assert Finance::TransactionTag.exists?(tag_id: @tag.id, transaction_id: entry.id)
  end

  test "an inactive rule is never applied" do
    transaction("Starbucks", "-6.50")
    Finance::TagRule.create!(user: @user, tag: @tag, merchant_key: "starbucks", active: false)
    result = Finance::TagRuleApplier.apply!(user: @user)
    assert_equal 0, result[:applied]
    assert_nil result[:batch_id]
  end
end
