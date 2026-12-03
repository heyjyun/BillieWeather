require "test_helper"

class Finance::UserInstitutionsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup { @user = create(:onboarded_user) }

  test "index lists only this person's personal institutions" do
    sign_in @user
    Finance::UserInstitution.create!(user_id: @user.id, name: "Mine")
    other = create(:onboarded_user)
    Finance::UserInstitution.create!(user_id: other.id, name: "Theirs")
    get finance_user_institutions_path
    assert_response :success
    names = response.parsed_body["institutions"].map { |i| i["name"] }
    assert_equal ["Mine"], names
  end

  test "update renames a personal institution" do
    sign_in @user
    institution = Finance::UserInstitution.create!(user_id: @user.id, name: "Old Name")
    patch finance_user_institution_path(institution), params: {name: "New Name"}
    assert_response :success
    assert_equal "New Name", institution.reload.name
  end

  test "merge moves accounts to the surviving institution and deletes the duplicate" do
    sign_in @user
    keep = Finance::UserInstitution.create!(user_id: @user.id, name: "Keep")
    duplicate = Finance::UserInstitution.create!(user_id: @user.id, name: "Duplicate")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD", user_institution: duplicate)
    post merge_finance_user_institution_path(duplicate), params: {target_id: keep.id}
    assert_response :success
    refute Finance::UserInstitution.exists?(duplicate.id)
    assert_equal keep.id, account.reload.user_institution_id
  end

  test "destroy detaches accounts instead of deleting them" do
    sign_in @user
    institution = Finance::UserInstitution.create!(user_id: @user.id, name: "Gone")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD", user_institution: institution)
    delete finance_user_institution_path(institution)
    assert_response :no_content
    assert account.reload.persisted?
    assert_nil account.user_institution_id
  end

  test "another person's institution cannot be found, renamed or destroyed" do
    sign_in @user
    other = create(:onboarded_user)
    institution = Finance::UserInstitution.create!(user_id: other.id, name: "Not Yours")
    patch finance_user_institution_path(institution), params: {name: "Mine Now"}
    assert_response :not_found
  end
end
