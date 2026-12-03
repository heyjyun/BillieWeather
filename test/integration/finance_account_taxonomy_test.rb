require "test_helper"

# The two-level account taxonomy: refined types live in account_subtype beside the unchanged base type.
class FinanceAccountTaxonomyTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    sign_in @user
    get finance_accounts_path # creates the USD profile
  end

  test "groups list every base type and subtype exactly once, in the owner's order" do
    assert_equal({
      "liquid" => %w[checking savings cash payment_app term_deposit],
      "financial" => %w[investment receivable retirement],
      "liabilities" => %w[credit_card mortgage auto_loan personal_loan loan],
      "other" => %w[other custom]
    }, Finance::Domain::ACCOUNT_GROUPS)
    assert_equal Finance::BankAccount::DISPLAY_TYPES.uniq, Finance::BankAccount::DISPLAY_TYPES
    assert_empty Finance::BankAccount::TYPES - Finance::BankAccount::DISPLAY_TYPES
    Finance::BankAccount::SUBTYPES.each { |subtype, base| assert_includes Finance::BankAccount::TYPES, base, subtype }
    %w[en es ja ko zh-CN zh-TW].each do |locale|
      Finance::BankAccount::DISPLAY_TYPES.each { |type| assert I18n.exists?("billie.ledger.account_types.#{type}", locale), "#{locale} #{type}" }
      Finance::Domain::ACCOUNT_GROUPS.each_key { |group| assert I18n.exists?("billie.ledger.account_groups.#{group}", locale), "#{locale} #{group}" }
    end
  end

  test "creating from the grouped selector stores base + subtype and keeps liability semantics" do
    post finance_accounts_path, params: {finance_bank_account: {custom_name: "Home", display_type: "mortgage", opening_balance: "250000"}, amount_as_owed: "1"}
    account = @user.finance_bank_accounts.find_by!(custom_name: "Home")
    assert_equal ["loan", "mortgage", "mortgage"], [account.account_type, account.account_subtype, account.display_type]
    assert account.liability?
    assert_equal BigDecimal("-250000"), account.opening_balance

    get finance_accounts_path
    assert_includes response.body, I18n.t("billie.ledger.account_types.mortgage")
    get edit_finance_account_path(account)
    assert_select "select[name='finance_bank_account[display_type]'] optgroup[label=?] option[selected][value='mortgage']", I18n.t("billie.ledger.account_groups.liabilities")
  end

  test "typed institution with multiple registry matches is kept as a personal pick" do
    post finance_accounts_path, params: {finance_bank_account: {custom_name: "Household", display_type: "checking"}, institution_name: "My Credit Union"}
    account = @user.finance_bank_accounts.find_by!(custom_name: "Household")
    assert_nil account.global_institution_id
    assert_equal "My Credit Union", account.user_institution.name
  end

  test "existing accounts keep their classification; a compatible subtype is never silently dropped" do
    legacy = @user.finance_bank_accounts.create!(manual: true, name: "Legacy loan", account_type: "loan", currency: "USD")
    assert_nil legacy.account_subtype
    assert_equal "loan", legacy.display_type

    refined = @user.finance_bank_accounts.create!(manual: true, name: "Car", account_type: "auto_loan", currency: "USD")
    assert_equal %w[loan auto_loan], [refined.account_type, refined.account_subtype]
    refined.update!(account_type: "loan", note: "unchanged base type")
    assert_equal "auto_loan", refined.reload.account_subtype, "a writer passing the same base type keeps the refined type"

    patch finance_account_path(refined), params: {finance_bank_account: {display_type: "loan"}}
    assert_nil refined.reload.account_subtype, "an explicit choice of the plain type clears the subtype"
    patch finance_account_path(refined), params: {finance_bank_account: {display_type: "savings"}}
    assert_equal ["savings", nil], [refined.reload.account_type, refined.account_subtype]

    refined.account_subtype = "retirement"
    assert_not refined.valid?, "a subtype must belong to its base type"
    assert_raises(ActiveRecord::StatementInvalid) { refined.update_column(:account_subtype, "retirement") }
  end

  test "reviewed AI capture accepts refined types and signs new loans as debt" do
    rows = [{"name" => "House", "type" => "mortgage", "currency" => "USD", "amount" => "300000", "date" => "2026-11-01"},
      {"name" => "401k", "type" => "retirement", "currency" => "USD", "amount" => ""}]
    post finance_account_capture_path, params: {key: SecureRandom.uuid, source: "text", confirmed: true, rows: rows}, as: :json
    assert_response :success
    house = @user.finance_bank_accounts.find_by!(name: "House")
    assert_equal ["loan", "mortgage"], [house.account_type, house.account_subtype]
    assert_equal BigDecimal("-300000"), house.opening_balance
    retirement = @user.finance_bank_accounts.find_by!(name: "401k")
    assert_equal ["investment", "retirement"], [retirement.account_type, retirement.account_subtype]
    assert retirement.balance_pending?, "an unknown balance stays unknown"
  end
end
