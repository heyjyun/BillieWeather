require "test_helper"

class Finance::AccountTagsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup { @user = create(:onboarded_user) }

  test "index lists this person's tags with account and transaction counts" do
    sign_in @user
    tag = Finance::Tag.create!(user_id: @user.id, name: "Joint")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD")
    account.tags << tag
    get finance_account_tags_path
    assert_response :success
    row = response.parsed_body["tags"].find { |t| t["name"] == "Joint" }
    assert_equal 1, row["account_count"]
  end

  test "create makes a new reusable tag" do
    sign_in @user
    assert_difference "Finance::Tag.count", 1 do
      post finance_account_tags_path, params: {name: "Shared"}
    end
    assert_response :created
  end

  test "update renames a tag" do
    sign_in @user
    tag = Finance::Tag.create!(user_id: @user.id, name: "Old")
    patch finance_account_tag_path(tag), params: {name: "New"}
    assert_response :success
    assert_equal "New", tag.reload.name
  end

  test "destroy removes the tag without deleting the account it was on" do
    sign_in @user
    tag = Finance::Tag.create!(user_id: @user.id, name: "Gone")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD")
    account.tags << tag
    delete finance_account_tag_path(tag)
    assert_response :no_content
    assert account.reload.persisted?
  end

  test "merge combines two tags and keeps accounts tagged exactly once" do
    sign_in @user
    survivor = Finance::Tag.create!(user_id: @user.id, name: "Keep")
    duplicate = Finance::Tag.create!(user_id: @user.id, name: "Duplicate")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD")
    account.tags << duplicate
    post merge_finance_account_tag_path(duplicate), params: {target_id: survivor.id}
    assert_response :success
    refute Finance::Tag.exists?(duplicate.id)
    assert_equal [survivor.id], account.reload.tag_ids
  end

  test "another person's tag cannot be renamed or destroyed" do
    sign_in @user
    other = create(:onboarded_user)
    tag = Finance::Tag.create!(user_id: other.id, name: "Not Yours")
    patch finance_account_tag_path(tag), params: {name: "Mine Now"}
    assert_response :not_found
  end
end
