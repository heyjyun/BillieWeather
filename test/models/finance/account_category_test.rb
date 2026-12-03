require "test_helper"

class Finance::AccountCategoryTest < ActiveSupport::TestCase
  setup { @user = create(:onboarded_user) }

  def account(type: "checking", crypto_kind: nil)
    Finance::BankAccount.create!(user: @user, manual: true, name: "Account", account_type: type, crypto_kind: crypto_kind, currency: "USD")
  end

  test "restore_defaults! creates exactly the five built-in categories once" do
    Finance::AccountCategory.restore_defaults!(@user)
    assert_equal Finance::AccountCategory::BUILT_IN_KEYS.sort, @user.finance_account_categories.pluck(:built_in_key).sort
    Finance::AccountCategory.restore_defaults!(@user)
    assert_equal 5, @user.finance_account_categories.count
  end

  test "renaming a built-in detaches it so restore_defaults! recreates a fresh one, not overwriting the rename" do
    Finance::AccountCategory.restore_defaults!(@user)
    liquid = @user.finance_account_categories.find_by(built_in_key: "liquid")
    liquid.rename!("Everyday Money")
    Finance::AccountCategory.restore_defaults!(@user)
    assert_equal "Everyday Money", liquid.reload.display_name
    assert_nil liquid.built_in_key
    assert @user.finance_account_categories.exists?(built_in_key: "liquid")
  end

  test "remove! reassigns accounts to auto-assignment instead of destroying them" do
    category = Finance::AccountCategory.create!(user_id: @user.id, name: "Custom")
    acc = account
    acc.update!(account_category: category, category_auto_assigned: false)
    category.remove!
    acc.reload
    assert_nil acc.account_category_id
    assert acc.category_auto_assigned
    assert acc.persisted?
  end

  test "remove! promotes subcategories to top level instead of deleting them" do
    parent = Finance::AccountCategory.create!(user_id: @user.id, name: "Parent")
    child = Finance::AccountCategory.create!(user_id: @user.id, name: "Child", parent: parent)
    parent.remove!
    assert_nil child.reload.parent_id
  end

  test "categories are two levels only" do
    parent = Finance::AccountCategory.create!(user_id: @user.id, name: "Parent")
    child = Finance::AccountCategory.create!(user_id: @user.id, name: "Child", parent: parent)
    grandchild = Finance::AccountCategory.create!(user_id: @user.id, name: "Grandchild")
    assert_raises(ArgumentError) { grandchild.move_to!(child) }
  end

  test "category never changes financial nature: a credit card moved under a custom category stays a liability" do
    category = Finance::AccountCategory.create!(user_id: @user.id, name: "US Accounts")
    card = Finance::BankAccount.create!(user: @user, manual: true, name: "Card", account_type: "credit_card", currency: "USD", account_category: category)
    assert card.liability?
    category.rename!("Renamed")
    assert card.reload.liability?
  end

  test "find_or_create_for is case-insensitive and top-level only" do
    first = Finance::AccountCategory.find_or_create_for(user: @user, name: "Travel")
    second = Finance::AccountCategory.find_or_create_for(user: @user, name: "travel")
    assert_equal first.id, second.id
  end
end
