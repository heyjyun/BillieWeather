require "test_helper"

class Finance::UserInstitutionTest < ActiveSupport::TestCase
  setup { @user = create(:onboarded_user) }

  test "find_or_create_for reuses an existing institution case-insensitively" do
    first = Finance::UserInstitution.find_or_create_for(user: @user, name: "My Credit Union")
    second = Finance::UserInstitution.find_or_create_for(user: @user, name: "my credit union")
    assert_equal first.id, second.id
    assert_equal 1, Finance::UserInstitution.where(user_id: @user.id).count
  end

  test "find_or_create_for returns nil for blank input" do
    assert_nil Finance::UserInstitution.find_or_create_for(user: @user, name: "   ")
  end

  test "personal institutions are isolated per user" do
    other = create(:onboarded_user)
    mine = Finance::UserInstitution.find_or_create_for(user: @user, name: "Neighborhood Bank")
    theirs = Finance::UserInstitution.find_or_create_for(user: other, name: "Neighborhood Bank")
    refute_equal mine.id, theirs.id
  end

  test "merge_into! moves accounts and deletes the duplicate" do
    keep = Finance::UserInstitution.create!(user_id: @user.id, name: "Keep Bank")
    duplicate = Finance::UserInstitution.create!(user_id: @user.id, name: "Dup Bank")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD", user_institution: duplicate)
    duplicate.merge_into!(keep)
    assert_equal keep.id, account.reload.user_institution_id
    refute Finance::UserInstitution.exists?(duplicate.id)
  end

  test "merge_into! refuses to merge across users" do
    other = create(:onboarded_user)
    mine = Finance::UserInstitution.create!(user_id: @user.id, name: "Mine")
    theirs = Finance::UserInstitution.create!(user_id: other.id, name: "Theirs")
    assert_raises(ArgumentError) { mine.merge_into!(theirs) }
  end
end
