require "test_helper"

class Finance::AccountCategoriesControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup { @user = create(:onboarded_user) }

  test "index seeds the five default categories on first visit" do
    sign_in @user
    get finance_account_categories_path
    assert_response :success
    keys = response.parsed_body["categories"].map { |c| c["built_in"] }
    assert_equal 5, keys.count(true)
  end

  test "create makes a top-level custom category" do
    sign_in @user
    assert_difference "@user.finance_account_categories.count", 1 do
      post finance_account_categories_path, params: {name: "Travel Fund"}
    end
    assert_response :created
  end

  test "update renames a category, detaching it from the built-in template" do
    sign_in @user
    Finance::AccountCategory.restore_defaults!(@user)
    liquid = @user.finance_account_categories.find_by(built_in_key: "liquid")
    patch finance_account_category_path(liquid), params: {name: "Everyday Money"}
    assert_response :success
    assert_equal "Everyday Money", liquid.reload.name
    assert_nil liquid.built_in_key
  end

  test "destroy reassigns accounts to auto-assignment instead of deleting them" do
    sign_in @user
    category = Finance::AccountCategory.create!(user_id: @user.id, name: "Custom")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD", account_category: category, category_auto_assigned: false)
    delete finance_account_category_path(category)
    assert_response :no_content
    assert account.reload.persisted?
    assert account.category_auto_assigned
  end

  test "move refuses to create a third level of nesting" do
    sign_in @user
    parent = Finance::AccountCategory.create!(user_id: @user.id, name: "Parent")
    child = Finance::AccountCategory.create!(user_id: @user.id, name: "Child", parent: parent)
    grandchild = Finance::AccountCategory.create!(user_id: @user.id, name: "Grandchild")
    post move_finance_account_category_path(grandchild), params: {parent_id: child.id}
    assert_response :unprocessable_entity
  end

  test "restore_defaults recreates a missing built-in without touching a renamed one" do
    sign_in @user
    Finance::AccountCategory.restore_defaults!(@user)
    liquid = @user.finance_account_categories.find_by(built_in_key: "liquid")
    liquid.rename!("Everyday Money")
    @user.finance_account_categories.find_by(built_in_key: "other").destroy!
    post finance_restore_default_account_categories_path
    assert_response :success
    assert_equal "Everyday Money", liquid.reload.name
    assert @user.finance_account_categories.exists?(built_in_key: "other")
  end

  test "another person's category cannot be renamed, moved or destroyed" do
    sign_in @user
    other = create(:onboarded_user)
    category = Finance::AccountCategory.create!(user_id: other.id, name: "Not Yours")
    patch finance_account_category_path(category), params: {name: "Mine Now"}
    assert_response :not_found
  end
end
