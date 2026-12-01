require "test_helper"
require "csv"
require "tempfile"

class FinanceAccountsOverviewTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  # Exercises optional modules (hidden by default since the Feature Library): sign people in with them on.
  include BillieModules::SignInWithFullSidebar

  setup do
    @user = create(:user)
    sign_in @user
    import(bank: "Chase", number: "1111", kind: "Checking", balance: "1000.00", name: "chase.csv")
    import(bank: "Bank of America", number: "2222", kind: "Savings", balance: "2500.00", name: "boa.csv")
    import(bank: "Capital One", number: "3333", kind: "Credit Card", balance: "300.00", name: "capone.csv")
    import(bank: "Discover Bank", number: "4444", kind: "Credit Card", balance: "120.50", name: "discover.csv")
  end

  def account(bank)
    Finance::BankAccount.find_by!(user_id: @user.id, bank_name: bank)
  end

  def page_data
    get finance_accounts_path
    assert_response :success
    JSON.parse(css_select("#accounts-table").first["data-table"])
  end

  def page_row(data, pattern) = data["rows"].find { |r| r["name"].to_s.match?(pattern) || r["institution"].to_s.match?(pattern) } || flunk("no row #{pattern}")

  # Accounts & Assets has no separate cash section any more: cash accounts and cash on hand are liquid
  # assets in the one list, and credit cards are liabilities, never cash (docs/architecture/accounts-contextual-ai.md).
  test "cash accounts are liquid assets and credit cards are liabilities, with one consolidated summary" do
    data = page_data
    assert_select "#cash-accounts", count: 0
    assert [page_row(data, /Chase/), page_row(data, /Bank of America/)].all? { |r| %w[checking savings].include?(r["type"]) && !r["liability"] }
    assert_equal [100_000, 250_000], [page_row(data, /Chase/), page_row(data, /Bank of America/)].map { |r| r["balance"] }
    assert_equal [[true, -30_000], [true, -12_050]], [page_row(data, /Capital One/), page_row(data, /Discover/)].map { |r| r.values_at("liability", "balance") }
    assert_nil data["rows"].find { |r| r["id"] == "cash-on-hand" }, "cash on hand that was never entered is not shown as $0.00"
    # Statement imports name no currency: those accounts stay out of the consolidated totals until their owner
    # chooses one (finance_fx_test), shown as unknown and explained, never as $0.00.
    summary = data["summary"]
    assert_equal [nil, nil, nil, nil, false, 4], summary.values_at("liquid", "financial", "liabilities", "net", "complete", "needsCurrency")
    assert_select "#net-worth", /Net account assets\s*—/
    @user.finance_bank_accounts.update_all(currency: "USD")
    summary = page_data["summary"]
    assert_equal ["3500.00", "3500.00", "420.50", "3079.50", true, 0], summary.values_at("liquid", "financial", "liabilities", "net", "complete", "needsCurrency")
    assert_select "#net-worth", /Net account assets\s*\$3,079\.50/
    assert_select "#net-worth", /Liquid assets\s*\$3,500\.00/
    # The no-JavaScript page lists every account with its balance; a liability shows what is owed.
    assert_select "#account-#{account("Capital One").id}", /\$?300\.00/
  end

  test "cash on hand is typed in, is added to the total, and is not a bank balance" do
    patch finance_profile_path, params: {finance_profile: {cash_on_hand: "125.50"}, return_to: "dashboard"}
    assert_redirected_to finance_dashboard_path(anchor: "accounts")
    profile = @user.finance_profile.reload
    assert_equal BigDecimal("125.50"), profile.cash_on_hand
    assert_equal @user.finance_today, profile.cash_on_hand_on
    assert_equal "statement", profile.balance_source, "typing cash on hand must not switch the bank balance to manual"
    assert_equal BigDecimal("3500.00"), profile.current_balance

    data = page_data
    cash = data["rows"].find { |r| r["id"] == "cash-on-hand" }
    assert_equal [12_550, "cash", true], cash.values_at("balance", "type", "readonly")
    assert_equal "125.50", data["summary"]["liquid"], "cash on hand counts; the imported accounts wait for a currency"
    assert_equal 4, data["summary"]["needsCurrency"]
    assert_includes data["links"]["profile"], finance_profile_path
  end

  test "cash on hand rejects negative and sub-cent amounts" do
    patch finance_profile_path, params: {finance_profile: {cash_on_hand: "50.00"}, return_to: "dashboard"}
    ["-5", "10.005", "abc"].each do |value|
      patch finance_profile_path, params: {finance_profile: {cash_on_hand: value}, return_to: "dashboard"}
      assert_redirected_to finance_dashboard_path(anchor: "accounts")
      follow_redirect!
      assert_select "[role='alert']"
      assert_equal BigDecimal("50.00"), @user.finance_profile.reload.cash_on_hand, "#{value.inspect} must not be saved"
    end
  end

  test "total cash counts cash on hand even before any statement balance is known" do
    other = create(:user)
    sign_out @user
    sign_in other
    patch finance_profile_path, params: {finance_profile: {cash_on_hand: "75.00"}, return_to: "dashboard"}
    data = page_data
    assert_equal ["75.00", "0.00"], data["summary"].values_at("liquid", "liabilities")
    assert_equal ["cash-on-hand"], data["rows"].map { |r| r["id"] }
  end

  test "a name you type always wins, everywhere, and survives later statements" do
    chase = account("Chase")
    original = chase.auto_name
    patch finance_bank_account_path(chase), params: {bank_account: {custom_name: "  My   main  checking "}}
    assert_redirected_to finance_dashboard_path(anchor: "accounts")
    assert_equal "My main checking", chase.reload.custom_name

    assert_equal "My main checking", page_row(page_data, /My main checking/)["name"]
    assert_select "#account-#{chase.id} a", text: "My main checking"
    get finance_forecast_path
    assert_select "#account-balances", text: /My main checking/
    get finance_statements_path
    assert_select "body", text: /My main checking/

    import(bank: "Chase", number: "1111", kind: "Checking", balance: "900.00", date: "2026-11-06", name: "chase-next.csv")
    assert_equal 1, Finance::BankAccount.where(user_id: @user.id, bank_name: "Chase").count
    assert_equal "My main checking", chase.reload.custom_name

    patch finance_bank_account_path(chase), params: {bank_account: {custom_name: "   "}}
    assert_nil chase.reload.custom_name
    assert_equal original, chase.display_name
  end

  test "names are limited and checked, and one account cannot be renamed by another user" do
    chase = account("Chase")
    patch finance_bank_account_path(chase), params: {bank_account: {custom_name: "x" * 61}}
    follow_redirect!
    assert_select "[role='alert']"
    assert_nil chase.reload.custom_name
    patch finance_bank_account_path(chase), params: {bank_account: {custom_name: "Bad\u0007name"}}
    assert_nil chase.reload.custom_name

    sign_out @user
    intruder = create(:user)
    sign_in intruder
    patch finance_bank_account_path(chase), params: {bank_account: {custom_name: "Hacked"}}
    assert_response :not_found
    assert_nil chase.reload.custom_name
  end

  test "names are shown as text, never as markup" do
    chase = account("Chase")
    patch finance_bank_account_path(chase), params: {bank_account: {custom_name: "<script>alert(1)</script>"}}
    get finance_accounts_path
    assert_not_includes response.body, "<script>alert(1)</script>"
    assert_includes response.body, "&lt;script&gt;alert(1)&lt;/script&gt;"
  end

  private

  def import(bank:, number:, kind:, balance:, name:, date: "2026-11-05")
    csv = CSV.generate do |rows|
      rows << ["Date", "Description", "Amount", "Balance", "Bank", "Account Number", "Account Type"]
      rows << [date, "Coffee #{name}", "-5.00", balance, bank, number, kind]
    end
    Tempfile.create(["billie-overview", ".csv"]) do |file|
      file.write(csv)
      file.rewind
      post finance_statements_path, params: {file: Rack::Test::UploadedFile.new(file.path, "text/csv", original_filename: name)}
    end
    assert_redirected_to finance_transactions_path, "#{name} should import"
  end
end
