require "test_helper"

class Finance::TransactionsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user: @user) { |p| p.currency = "USD" }
    @statement = Finance::Statement.create!(user: @user, filename: "a.csv", currency: "USD", sha256: "a" * 64, transaction_count: 10)
  end

  # An imported row (not a manual entry): #update's `tag_names` goes through Finance::Ledger#update's
  # display-fields path (apply_display), the one real editing form actually uses for this.
  def entry(description: "Starbucks", amount: "-6.50")
    Finance::Transaction.create!(user: @user, statement: @statement, booked_on: "2026-12-05", description: description,
      amount: amount, category: "Uncategorized")
  end

  test "explicitly removing a rule-added tag suppresses that rule for that transaction" do
    sign_in @user
    tag = Finance::Tag.create!(user: @user, name: "Study")
    transaction = entry
    rule = Finance::TagRule.create!(user: @user, tag: tag, merchant_key: "starbucks")
    Finance::TagRuleApplier.apply!(user: @user)
    assert Finance::TransactionTag.exists?(tag_id: tag.id, transaction_id: transaction.id)

    patch finance_transaction_path(transaction), params: {finance_transaction: {tag_names: ""}}
    assert_response :redirect
    refute Finance::TransactionTag.exists?(tag_id: tag.id, transaction_id: transaction.id)
    assert Finance::TagRuleSuppression.exists?(tag_rule_id: rule.id, transaction_id: transaction.id)

    # The suppression sticks: re-running the rule does not silently put the tag back.
    result = Finance::TagRuleApplier.apply!(user: @user)
    assert_equal 0, result[:applied]
    refute Finance::TransactionTag.exists?(tag_id: tag.id, transaction_id: transaction.id)
  end

  test "editing a transaction without touching tag_names does not suppress any rule" do
    sign_in @user
    tag = Finance::Tag.create!(user: @user, name: "Study")
    transaction = entry
    Finance::TagRule.create!(user: @user, tag: tag, merchant_key: "starbucks")
    Finance::TagRuleApplier.apply!(user: @user)

    patch finance_transaction_path(transaction), params: {finance_transaction: {note: "lunch"}}
    assert_response :redirect
    assert Finance::TransactionTag.exists?(tag_id: tag.id, transaction_id: transaction.id)
    assert_equal 0, Finance::TagRuleSuppression.count
  end

  test "keeping a tag through an edit (not removing it) does not suppress its rule" do
    sign_in @user
    tag = Finance::Tag.create!(user: @user, name: "Study")
    transaction = entry
    Finance::TagRule.create!(user: @user, tag: tag, merchant_key: "starbucks")
    Finance::TagRuleApplier.apply!(user: @user)

    patch finance_transaction_path(transaction), params: {finance_transaction: {tag_names: "Study"}}
    assert_response :redirect
    assert Finance::TransactionTag.exists?(tag_id: tag.id, transaction_id: transaction.id)
    assert_equal 0, Finance::TagRuleSuppression.count
  end
end
