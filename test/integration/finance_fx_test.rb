require "test_helper"

class FinanceFxTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  setup do
    @user = create(:user, time_zone: "Central Time (US & Canada)")
    sign_in @user
    @day = Time.current.in_time_zone(@user.time_zone).to_date
    @store = Finance::Fx::Store.new
    @sheet = Finance::Fx::Snapshot.new(base: "USD", rates: {"EUR" => "0.8", "CNY" => "7.2"}, provider: "Fixture",
      effective_on: @day, fetched_at: Time.now.utc.iso8601)
    2.times { @store.save(@sheet, synchronized_at: Time.now.utc) }
  end

  test "historical requests use their own retry schedule when the latest sheet is cached or unavailable" do
    synchronizer = Finance::Fx::Synchronizer.new(store: @store)
    day = @day - 3
    %i[cached unavailable busy].each do |current|
      history = []
      sync = ->(on: nil) { on ? history << on : current }
      @store.stub(:pending_history, [day]) do
        synchronizer.stub(:sync, sync) { assert_equal current, synchronizer.sync_with_history }
      end
      assert_equal(current == :busy ? [] : [day], history)
    end
  end

  def account(code, amount)
    Finance::BankAccount.create!(user: @user, manual: true, name: code, currency: code, account_type: "cash", opening_balance: amount)
  end

  test "Postgres preserves exact immutable evidence and the signed-in web and API preference is independent of ledger currency" do
    assert_equal 1, Finance::Fx::Store::Sheet.where(id: @sheet.id).count
    assert_equal @sheet.as_json, @store.latest(on: @day).as_json
    a = account("CNY", "720")
    account("USD", "20")
    get finance_settings_category_path("transactions")
    assert_response :success
    assert_select "#settings-currency"
    assert_no_difference("Finance::Transaction.count") do
      patch finance_fx_path, params: {fx: {base_currency: "EUR", fx_show_original: "1"}}
      assert_response :redirect
      get finance_fx_path
      assert_response :success
      assert_includes response.body, "96.00"
      assert_select "details small", text: /Fixture.*#{@day}/, count: 2
    end
    assert_equal BigDecimal(720), a.reload.opening_balance
    get client_api_v1_fx_path
    assert_response :unauthorized
    assert_equal "EUR", Finance::Fx::Preferences.new(@user).read[:base_currency]
    assert_equal "USD", @user.reload.finance_profile.currency
    get finance_dashboard_path
    assert_select "[data-fx-position], script[src='/billie-fx.js']", count: 0
    get finance_accounts_path
    assert_select "[data-fx-position]"
  end

  test "dated currency pockets and transfers preserve signed amounts, fee and user ownership" do
    source = account("CNY", "720")
    target = account("USD", "0")
    assert_no_difference("Finance::Fx::Portfolio::Pocket.count") do
      post pocket_finance_fx_path, params: {account_id: source.id, pocket: {currency: "EUR", amount: "", observed_on: @day}}
      assert_response :unprocessable_entity
    end
    post pocket_finance_fx_path, params: {account_id: source.id, pocket: {currency: "EUR", amount: "8", observed_on: @day}}
    assert_response :redirect
    ledger = Finance::Ledger.new(@user)
    out = ledger.create(kind: "transfer", amount: "73", destination_amount: "10", fee: "1", booked_on: @day.to_s,
      account_id: source.id, to_account_id: target.id)
    link = Finance::TransactionLink.find_by!(from_transaction_id: out.id)
    assert_equal ["CNY", "USD", "1.0"], link.fx_details.values_at("source_currency", "destination_currency", "fee")
    assert_equal [BigDecimal("-73"), BigDecimal(10)], [out.amount, link.to_transaction.amount]
    assert_no_difference("Finance::Transaction.count") { ledger.update(out, note: "reviewed") }
    assert_equal BigDecimal(10), link.to_transaction.reload.amount
    assert_empty @user.finance_transactions.included
    report = Finance::Fx::Portfolio.new(user: @user, on: @day).value(to: "USD")
    assert_equal "109.86", report.dig(:totals, :net_worth)
  end

  test "historical report uses transaction-specific rate and discloses missing historical references" do
    source = account("EUR", "50")
    row = Finance::Ledger.new(@user).create(kind: "expense", amount: "8", booked_on: (@day - 50).to_s, account_id: source.id, category: Finance::Transaction::UNCATEGORIZED)
    report = Finance::LedgerReport.new(user: @user)
    assert_equal 0, report.expense_total
    assert_includes report.valuation.missing_ids, row.id
    assert_includes @store.pending_history(on: @day), row.booked_on
    post evidence_finance_fx_path, params: {transaction_id: row.id, quote: {kind: "confirmed", rate: "1.5", to: "USD"}}
    assert_response :redirect
    post evidence_finance_fx_path, params: {transaction_id: row.id, quote: {kind: "confirmed", rate: "99", to: "USD"}}
    assert_response :conflict
    row.update!(tax_review: true)
    get finance_tax_preparation_path(format: :json)
    assert_response :success
    evidence = JSON.parse(response.body).fetch("records").sole
    assert_equal ["EUR", "USD", "-12.00", "confirmed"], evidence.values_at("original_currency", "converted_currency", "converted_amount", "rate_type")
    assert_equal BigDecimal(12), Finance::LedgerReport.new(user: @user).expense_total
  end

  test "authenticated clients receive changed archive revisions and update the shared preferences" do
    password = "fx-integration-fixture-0526"
    client = create(:onboarded_user, password: password, password_confirmation: password)
    post "/api/client/v1/session", params: {email: client.email, password: password}, as: :json
    assert_response :created
    auth = {"Authorization" => "Bearer #{response.parsed_body.fetch("token")}"}
    patch "/api/client/v1/account", params: {account: {fx: {base_currency: "JPY", fx_show_original: false}}}, headers: auth, as: :json
    assert_response :success
    get client_api_v1_fx_path, params: {archive: "1"}, headers: auth
    assert_response :success
    body = response.parsed_body
    assert_equal "JPY", body.dig("preferences", "base_currency")
    assert_equal false, body.dig("preferences", "fx_show_original")
    assert_equal @sheet.id, body.fetch("archive").sole.dig("snapshot", "id")
    get client_api_v1_fx_path, params: {archive: "1", known: body.fetch("archive_version")}, headers: auth
    assert_response :success
    refute response.parsed_body.key?("archive")
  end

  test "legacy accounts without an identified denomination remain incomplete until the owner specifies it" do
    a = account("USD", "100")
    a.update_column(:currency, nil)
    result = Finance::Fx::Portfolio.new(user: @user, on: @day).value(to: "USD")
    assert_nil result[:totals]
    assert_equal 1, result[:missing]
    patch finance_account_path(a), params: {finance_bank_account: {currency: "JPY"}}
    assert_response :redirect
    assert_equal "JPY", a.reload.currency
    refute a.update(currency: "EUR")
  end

  test "existing AI query skill uses dated deterministic FX evidence and tenant positions" do
    account("CNY", "720")
    other = create(:user)
    Finance::BankAccount.create!(user: other, manual: true, currency: "USD", name: "private", opening_balance: 500)
    executor = Struct.new(:actions).new([])
    tools = Ai::Tools.new(user: @user, executor: executor, skill: "billie-query")
    assert_includes tools.definitions.pluck(:name), "billie_fx_convert"
    value = tools.call("billie_fx_convert", {from: "CNY", to: "USD", amount: "720", on: @day.iso8601})
    assert_equal "100.00", value.dig(:data, :converted_amount)
    assert_equal @sheet.id, value.dig(:data, :snapshot_id)
    assert_equal "invalid_arguments", tools.call("billie_fx_convert", {from: "CNY", to: "USD", amount: "bad"})[:error]
    position = tools.call("billie_fx_position", {})
    assert_equal "100.00", position.dig(:data, :totals, :net_worth)
    refute position.dig(:data, :components).sole.key?(:account)
    assert_equal "unknown_tool", Ai::Tools.new(user: @user, executor: executor, skill: "billie-tax").call("billie_fx_position", {})[:error]
  end
end
