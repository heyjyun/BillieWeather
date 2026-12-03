require "test_helper"

class FinanceBusinessAccountingReportsTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  setup do
    @user = create(:onboarded_user)
    sign_in @user
  end

  test "a business book exposes its trial balance and scoped account details" do
    book = Finance::Book.default_for(@user)
    book.update!(book_type: "business")
    bank = Finance::BankAccount.create!(user: @user, manual: true, name: "Operating", currency: book.base_currency, account_type: "checking", opening_balance: 0)
    transaction = Finance::Transaction.create!(user: @user, bank_account: bank, booked_on: Date.yesterday,
      description: "Materials", amount: -24, source_currency: book.base_currency, kind: "expense", entry_origin: "manual")
    result = Finance::Accounting::Poster.new(book).post_transaction(transaction)
    assert result.posted?
    account = result.entry.lines.find { |line| line.functional_amount.positive? }.ledger_account
    get finance_ledger_report_path, params: {preset: "all_time", ledger_account_id: account.id}
    assert_response :success
    assert_select "#business-trial-balance"
    assert_select "#business-trial-balance a[href*='ledger_account_id=#{account.id}']"
    assert_select "#business-general-ledger tbody tr", count: 1
    assert_select "#business-general-ledger tbody td", text: "24.00"

    foreign_book = Finance::Book.default_for(create(:user))
    foreign_account = Finance::Accounting::ChartOfAccounts.new(foreign_book).system("fees")
    get finance_ledger_report_path, params: {ledger_account_id: foreign_account.id}
    assert_response :success
    assert_select "#business-general-ledger", count: 0
  end

  test "a personal book does not display accounting panels" do
    Finance::Book.default_for(@user)
    get finance_ledger_report_path
    assert_response :success
    assert_select "#business-trial-balance", count: 0
  end
end
