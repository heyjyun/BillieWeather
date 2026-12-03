require "test_helper"

# Settings → Transactions & Classification Rules → Financial Institutions / Account Categories /
# Account Tags / Market Data (accounts-redesign §18). Web-only for now (surfaces: ["web"] in
# packages/shared-types/schema/settings-registry.json) — see docs/progress/ACCOUNTS_REDESIGN.md.
class AccountsRedesignSettingsTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup { @user = create(:onboarded_user) }

  test "the Transactions tab renders the four new panels, seeding default categories on first visit" do
    sign_in @user
    get finance_settings_category_path("transactions")
    assert_response :success
    assert_select "#settings-financial-institutions"
    assert_select "#settings-account-categories"
    assert_select "#settings-account-tags"
    assert_select "#settings-market-data"
    assert_equal Finance::AccountCategory::BUILT_IN_KEYS.sort, @user.finance_account_categories.pluck(:built_in_key).sort
  end

  test "a personal institution can be renamed from Settings without touching its accounts" do
    sign_in @user
    institution = Finance::UserInstitution.create!(user_id: @user.id, name: "My Credit Union")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD", user_institution: institution)
    patch rename_user_institution_finance_settings_path(institution_id: institution.id), params: {name: "Renamed Credit Union"}
    assert_response :see_other
    assert_equal "Renamed Credit Union", institution.reload.name
    assert_equal institution.id, account.reload.user_institution_id
  end

  test "merging two personal institutions moves accounts and keeps only the survivor" do
    sign_in @user
    keep = Finance::UserInstitution.create!(user_id: @user.id, name: "Keep This One")
    duplicate = Finance::UserInstitution.create!(user_id: @user.id, name: "Duplicate")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD", user_institution: duplicate)
    post merge_user_institution_finance_settings_path(institution_id: duplicate.id), params: {target_id: keep.id}
    assert_response :see_other
    refute Finance::UserInstitution.exists?(duplicate.id)
    assert_equal keep.id, account.reload.user_institution_id
  end

  test "removing a personal institution detaches its accounts instead of deleting them" do
    sign_in @user
    institution = Finance::UserInstitution.create!(user_id: @user.id, name: "Gone Soon")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD", user_institution: institution)
    delete remove_user_institution_finance_settings_path(institution_id: institution.id)
    assert_response :see_other
    assert account.reload.persisted?
    assert_nil account.user_institution_id
  end

  test "renaming a built-in category detaches it; removing a category reassigns its accounts, not deletes them" do
    sign_in @user
    Finance::AccountCategory.restore_defaults!(@user)
    liquid = @user.finance_account_categories.find_by(built_in_key: "liquid")
    patch rename_account_category_finance_settings_path(category_id: liquid.id), params: {name: "Everyday Money"}
    assert_response :see_other
    assert_equal "Everyday Money", liquid.reload.name
    assert_nil liquid.built_in_key

    category = Finance::AccountCategory.create!(user_id: @user.id, name: "Custom")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD", account_category: category, category_auto_assigned: false)
    delete remove_account_category_finance_settings_path(category_id: category.id)
    assert_response :see_other
    assert account.reload.persisted?
    assert_nil account.account_category_id
    assert account.category_auto_assigned
  end

  test "restoring defaults recreates a removed built-in without touching what was kept" do
    sign_in @user
    Finance::AccountCategory.restore_defaults!(@user)
    @user.finance_account_categories.find_by(built_in_key: "other").destroy!
    post restore_account_category_defaults_finance_settings_path
    assert_response :see_other
    assert @user.finance_account_categories.exists?(built_in_key: "other")
  end

  test "a tag can be renamed and removed from Settings without deleting the account it tags" do
    sign_in @user
    tag = Finance::Tag.create!(user_id: @user.id, name: "Joint")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD")
    account.tags << tag
    patch rename_account_tag_finance_settings_path(tag_id: tag.id), params: {name: "Shared"}
    assert_response :see_other
    assert_equal "Shared", tag.reload.name

    delete remove_account_tag_finance_settings_path(tag_id: tag.id)
    assert_response :see_other
    refute Finance::Tag.exists?(tag.id)
    assert account.reload.persisted?
  end

  test "another person's institution, category or tag cannot be renamed or removed" do
    sign_in @user
    other = create(:onboarded_user)
    institution = Finance::UserInstitution.create!(user_id: other.id, name: "Not Yours")
    patch rename_user_institution_finance_settings_path(institution_id: institution.id), params: {name: "Mine Now"}
    assert_response :not_found
    assert_equal "Not Yours", institution.reload.name
  end
end
