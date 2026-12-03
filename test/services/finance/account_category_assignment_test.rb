require "test_helper"

# Deterministic (BAIE "S0") auto-assignment — no LLM call (spec §6).
class Finance::AccountCategoryAssignmentTest < ActiveSupport::TestCase
  setup { @user = create(:onboarded_user) }

  def account(type:, crypto_kind: nil)
    Finance::BankAccount.new(user: @user, manual: true, name: "A", account_type: type, crypto_kind: crypto_kind, currency: "USD")
  end

  test "built_in_key_for a crypto account is always crypto, regardless of base type" do
    assert_equal "crypto", Finance::AccountCategoryAssignment.built_in_key_for(account(type: "investment", crypto_kind: "exchange"))
  end

  test "built_in_key_for a liability is always liabilities" do
    assert_equal "liabilities", Finance::AccountCategoryAssignment.built_in_key_for(account(type: "credit_card"))
  end

  test "built_in_key_for liquid types" do
    %w[checking savings cash payment_app].each do |type|
      assert_equal "liquid", Finance::AccountCategoryAssignment.built_in_key_for(account(type: type))
    end
  end

  test "built_in_key_for financial types" do
    %w[investment receivable].each do |type|
      assert_equal "financial", Finance::AccountCategoryAssignment.built_in_key_for(account(type: type))
    end
  end

  test "apply! sets the category and creates the default template on first use" do
    acc = account(type: "checking")
    acc.save!
    Finance::AccountCategoryAssignment.apply!(acc)
    assert_equal "liquid", acc.account_category.built_in_key
  end

  test "apply! never overwrites a manual pick" do
    acc = account(type: "checking")
    acc.save!
    custom = Finance::AccountCategory.create!(user_id: @user.id, name: "My Own")
    acc.update!(account_category: custom, category_auto_assigned: false)
    Finance::AccountCategoryAssignment.apply!(acc)
    assert_equal custom.id, acc.account_category_id
  end
end
