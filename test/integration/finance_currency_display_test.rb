require "test_helper"

# Currency Display and transaction amount details (docs/architecture/multi-currency-ledger.md §7).
class FinanceCurrencyDisplayTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  Recorder = Finance::Settlements::Recorder

  setup do
    @user = create(:user)
    @day = Date.current
    store = Finance::Fx::Store.new
    store.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "CNY" => "7.2", "EUR" => "0.9"},
      provider: "Fixture", effective_on: @day - 3, fetched_at: ((@day - 3).to_time.utc + 3600).iso8601), synchronized_at: Time.now.utc)
    Finance::Book.create!(user: @user, name: "Personal", base_currency: "CNY", default_book: true)
    @bank = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB Debit", currency: "CNY", account_type: "checking", opening_balance: 1000,
      opening_balance_on: @day - 30)
    @card = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB Credit", currency: "CNY", account_type: "credit_card", opening_balance: 0)
    Finance::Fx::Portfolio::Pocket.create!(bank_account: @bank, currency: "USD", amount: 50, observed_on: @day - 2)
    sign_in @user
  end

  def purchase(amount: -100, currency: "USD", account: @card)
    Finance::Transaction.create!(user: @user, bank_account: account, booked_on: @day - 5, description: "AMAZON MKTPLACE", amount: amount,
      source_currency: currency, kind: "expense", category: "Shopping", entry_origin: "manual")
  end

  def table_data
    get finance_accounts_path
    assert_response :success
    JSON.parse(css_select("#accounts-table").first["data-table"])
  end

  test "setting the mode writes only the preference row and the table data reports it" do
    before = @bank.reload.attributes
    transactions = Finance::Transaction.where(user_id: @user.id).order(:id).map(&:attributes)

    patch currency_display_finance_account_path(@bank), params: {mode: "multi"}, as: :json
    assert_response :success
    assert_equal({"account_id" => @bank.id.to_s, "currency_display" => "multi"}, JSON.parse(response.body))
    assert_equal "multi", Finance::AccountDisplayPreference.find_by!(user_id: @user.id, bank_account_id: @bank.id).currency_display_mode
    assert_equal before, @bank.reload.attributes
    assert_equal transactions, Finance::Transaction.where(user_id: @user.id).order(:id).map(&:attributes)

    patch currency_display_finance_account_path(@bank), params: {mode: "both"}, as: :json
    assert_response :unprocessable_entity
    assert_equal 1, Finance::AccountDisplayPreference.where(user_id: @user.id).count

    rows = table_data.fetch("rows").index_by { |r| r["id"] }
    bank = rows.fetch(@bank.id.to_s)
    assert_equal "multi", bank["currency_display"]
    assert_equal "single", rows.fetch(@card.id.to_s)["currency_display"]
    assert_equal [{"currency" => "CNY", "native_balance" => "1000.00", "primary" => true, "observed_on" => nil},
      {"currency" => "USD", "native_balance" => "50.00", "primary" => false, "observed_on" => (@day - 2).iso8601}], bank["currencies"]
    # 1000 CNY + 50 USD × 7.2 at the market sheet: derived, labelled as converted.
    assert_equal({"amount" => "1360.00", "currency" => "CNY", "complete" => true, "market" => true}, bank["consolidated"])
  end

  test "the account form offers both modes and saves the choice as a preference" do
    get edit_finance_account_path(@bank)
    assert_response :success
    assert_select "#currency-display input[type=radio][name=currency_display]", 2
    assert_select "#currency_display_single[checked]"
    assert_not_includes response.body, "holds multiple currencies"

    patch finance_account_path(@bank), params: {finance_bank_account: {custom_name: "Everyday"}, currency_display: "multi"}
    assert_redirected_to finance_accounts_path
    assert_equal "multi", Finance::AccountDisplayPreference.modes_for(@user, [@bank.id])[@bank.id]
    assert_equal "CNY", @bank.reload.currency
  end

  test "another owner's account is not found and nothing is written" do
    other = create(:user)
    theirs = Finance::BankAccount.create!(user: other, manual: true, name: "Theirs", currency: "USD", account_type: "checking", opening_balance: 5)
    patch currency_display_finance_account_path(theirs), params: {mode: "multi"}, as: :json
    assert_response :not_found
    assert_equal 0, Finance::AccountDisplayPreference.count
  end

  test "an unknown balance is a nil native balance and no consolidated value, never zero" do
    @card.update!(balance_pending: true)
    card = table_data.fetch("rows").find { |r| r["id"] == @card.id.to_s }
    assert_nil card["currencies"].first["native_balance"]
    assert_nil card["consolidated"]["amount"]
  end

  test "a pending foreign purchase shows its original amount, the estimate and a Pending marker" do
    entry = purchase
    get edit_finance_entry_path(entry)
    assert_response :success
    assert_select "#entry-status", text: "Pending"
    assert_select "#original-amount", text: /100\.00/
    assert_select "#original-amount", text: /USD/
    assert_select "#bank-settlement", 0
    assert_select "#converted-amount", text: /≈/
    assert_select "#converted-amount", text: /720\.00/

    get finance_transactions_path
    assert_response :success
    assert_select "[data-entry-status=pending]", text: "Pending"
  end

  test "a settled purchase shows the bank settlement, its date and the effective rate" do
    entry = purchase
    Recorder.attach!(transaction: entry, amount: -725, currency: "CNY", on: @day - 2)
    get edit_finance_entry_path(entry)
    assert_response :success
    assert_select "#entry-status", text: "Posted"
    assert_select "#original-amount", text: /100\.00/
    assert_select "#bank-settlement", text: /725\.00/
    assert_select "#bank-settlement", text: /CNY/
    assert_select "#settlement-rate", text: /1 USD = 7\.25 CNY/
    assert_select "#amount-details dt", text: "Effective rate"
    assert_select "#converted-amount", 0

    get finance_transactions_path
    assert_select "[data-entry-status=pending]", 0
  end

  test "a partial settlement is labelled Partially settled" do
    entry = purchase
    Recorder.attach!(transaction: entry, amount: "-362.50", currency: "CNY", on: @day - 2, original_portion: "-50", final: false)
    get edit_finance_entry_path(entry)
    assert_select "#entry-status", text: "Partially settled"
    assert_select "#estimated-amount", text: /50\.00/
  end

  test "every new string exists in every supported locale" do
    keys = ->(h, prefix = nil) { h.flat_map { |k, v| v.is_a?(Hash) ? keys.call(v, [prefix, k].compact.join(".")) : [[prefix, k].compact.join(".")] } }
    expected = keys.call(I18n.t("billie.multi_currency", locale: :en)).sort
    %i[zh-CN zh-TW ja ko es].each do |locale|
      assert_equal expected, keys.call(I18n.t("billie.multi_currency", locale: locale)).sort, locale.to_s
    end
  end
end
