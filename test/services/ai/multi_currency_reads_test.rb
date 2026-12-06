require "test_helper"

# BAIE reads of the unified multi-currency ledger are deterministic projections; estimates stay labelled.
class Ai::MultiCurrencyReadsTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @today = @user.finance_today
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "CNY" => "7.2"}, provider: "Fixture",
      effective_on: @today - 1, fetched_at: Time.now.utc.iso8601), synchronized_at: Time.now.utc)
    @card = Finance::BankAccount.create!(user: @user, manual: true, name: "Card", currency: "CNY", account_type: "credit_card")
    @pending = Finance::Transaction.create!(user: @user, bank_account: @card, booked_on: @today - 1, description: "AMAZON", amount: -100,
      source_currency: "USD", kind: "expense", category: "Shopping", entry_origin: "manual")
    @reads = Ai::FinancialReads.new(@user)
  end

  test "pending purchases are estimates in their original currency and never inside a native balance" do
    data = @reads.call("billie_transaction_amounts", {"to" => "CNY", "pending_only" => true})[:data]
    row = data[:transactions].sole
    assert_nil row[:confirmed_settlement]
    assert_equal({amount: "-100.00", currency: "USD"}, row[:pending_estimate])
    assert_equal ["-720.00", true], row[:display].values_at(:amount, :estimated)
    account = @reads.call("billie_account_currencies", {"to" => "CNY"})[:data][:accounts].sole
    assert_equal [{currency: "CNY", native_balance: "0.0", primary: true, observed_on: nil}], account[:currencies]
    assert_equal [{amount: "-100.00", currency: "USD", estimated: true}], account[:pending_estimates]
  end

  test "merchant memory retrieves only confirmed mappings owned by the caller" do
    @user.finance_merchant_rules.create!(merchant_key: "星巴克", category: "Shopping", income: false)
    query = {"merchant" => "星巴克"}
    assert_equal ["Shopping"], @reads.call("billie_memory", query).dig(:data, :matches).pluck(:category)
    assert_empty Ai::FinancialReads.new(create(:user)).call("billie_memory", query).dig(:data, :matches)
    assert_equal "invalid_arguments", @reads.call("billie_memory", {"merchant" => []})[:error]
  end

  test "only confirmed and current personal experience is retrievable" do
    intent = "account.create"
    attributes = {request_id: SecureRandom.uuid, schema_version: "1.0", client: "web", intent: intent, status: "completed",
                  confirmation_outcome: "confirmed", execution_outcome: "committed"}
    row = BillieCommand::CommandRequest.create!(**attributes, user: @user)
    query = {"operation" => intent}
    assert_nil @reads.call("billie_memory", query).dig(:data, :last_confirmed_on)
    @user.update!(time_zone: "Central Time (US & Canada)")
    committed = 3.days.ago.utc.beginning_of_day + 1.hour
    receipt = row.executions.create!(user: @user, status: "committed", committed_at: committed, risk: "medium",
      plan_digest: "synthetic", expires_at: committed, idempotency_key: "memory-test")
    row.update!(intent: "spending.query", intents: ["spending.query", intent])
    assert_equal (committed.to_date - 1).iso8601, @reads.call("billie_memory", query).dig(:data, :last_confirmed_on)
    assert_nil @reads.call("billie_memory", {"operation" => "spending.query"}).dig(:data, :last_confirmed_on)
    assert_nil Ai::FinancialReads.new(create(:user)).call("billie_memory", query).dig(:data, :last_confirmed_on)
    receipt.update!(status: "completed", committed_at: 91.days.ago)
    assert_nil @reads.call("billie_memory", query).dig(:data, :last_confirmed_on)
    receipt.update!(committed_at: committed)
    row.update!(undone: true)
    assert_nil @reads.call("billie_memory", query).dig(:data, :last_confirmed_on)
    assert_equal "invalid_arguments", @reads.call("billie_memory", {"operation" => "unknown"})[:error]
  end

  test "settled purchases expose the bank settlement and its rate source" do
    Finance::Settlements::Recorder.attach!(transaction: @pending, amount: -725, currency: "CNY", on: @today)
    row = @reads.call("billie_transaction_amounts", {"transaction_id" => @pending.id})[:data][:transactions].sole
    assert_equal({amount: "-725.00", currency: "CNY"}, row[:confirmed_settlement])
    assert_equal "derived", row.dig(:settlement_rate, :source)
    assert_equal({amount: "-100.00", currency: "USD", basis: "original"}, row[:original])
  end

  test "other owners' transactions are not readable and arguments are validated" do
    other = create(:user)
    assert_empty Ai::FinancialReads.new(other).call("billie_transaction_amounts", {"transaction_id" => @pending.id})[:data][:transactions]
    assert_equal "invalid_arguments", @reads.call("billie_transaction_amounts", {"to" => "XXX"})[:error]
    assert_equal "invalid_arguments", @reads.call("billie_account_currencies", {"surprise" => 1})[:error]
  end

  test "capped transaction evidence declares an extra matching row and a capped pending list" do
    count = Ai::FinancialReads::LIMIT
    count.times do |n|
      @user.finance_transactions.create!(bank_account: @card, booked_on: @today, description: "Synthetic #{n}", amount: -1,
        source_currency: "USD", kind: "expense", category: "Shopping", entry_origin: "manual")
    end
    page = @reads.call("billie_transaction_amounts", {pending_only: true}).fetch(:data)
    assert_equal [count, true, count], [page[:limit], page[:has_more], page[:transactions].size]
    single = @reads.call("billie_transaction_amounts", {transaction_id: @pending.id}).fetch(:data)
    assert_equal false, single[:has_more]
    portfolio = @reads.call("billie_account_currencies", {}).fetch(:data)
    assert_equal [1, 0, count], portfolio.values_at(:total_active_accounts, :omitted_accounts, :pending_estimate_limit_per_account)
    account = portfolio[:accounts].sole
    assert_equal [count + 1, count], [account[:pending_estimate_count], account[:pending_estimates].size]
  end

  test "invalid selectors cannot silently widen the advertised read" do
    [["billie_transaction_amounts", {pending_only: "true"}], ["billie_transaction_amounts", {transaction_id: nil}],
      ["billie_receivables_risk", {invoice_id: nil}], ["billie_forecast", {days: 30.0}],
      ["billie_command_capabilities", {text: "x" * 501}], ["billie_fx_convert", {from: "USD", to: "CNY"}],
      ["billie_project_report", {start_date: @today.iso8601}]].each do |name, invalid|
      assert_equal({error: "invalid_arguments"}, @reads.call(name, invalid))
    end
    assert_equal @pending.id, @reads.call("billie_transaction_amounts", {pending_only: false}).dig(:data, :transactions).sole[:id]
  end

  test "sensitive labels are withheld without removing the financial evidence from a tool result" do
    @card.update!(custom_name: "Card 4111 1111 1111 1111")
    @pending.update!(description: "secret: synthetic-fixture")
    account = @reads.call("billie_account_currencies", {}).dig(:data, :accounts).sole
    assert_equal "[redacted]", account[:name]
    assert_equal "CNY", account[:currencies].sole[:currency]
    row = @reads.call("billie_transaction_amounts", {transaction_id: @pending.id}).dig(:data, :transactions).sole
    assert_equal "[redacted]", row[:description]
    assert_equal "-100.00", row.dig(:original, :amount)
  end

  test "a crypto account's consolidated value includes its live holding value, never silently zero" do
    crypto_account = Finance::BankAccount.create!(user: @user, manual: true, name: "Exchange", account_type: "investment", crypto_kind: "exchange", currency: "USD")
    Finance::CryptoHolding.create!(bank_account: crypto_account, crypto_asset_id: "btc", quantity: "1")
    Finance::MarketData::Store.write(Finance::MarketData::PricePoint.new(asset_id: "btc", price: BigDecimal(30000), source: "coinbase", fetched_at: Time.current, stale: false))
    original = Finance::MarketData::Providers.method(:chain_for)
    Finance::MarketData::Providers.define_singleton_method(:chain_for) { |_asset_id| [] }
    row = @reads.call("billie_account_currencies", {"to" => "USD"})[:data][:accounts].find { |a| a[:name] == "Exchange" }
    assert_equal BigDecimal(30000), BigDecimal(row.dig(:consolidated, :net))
    assert row.dig(:consolidated, :complete)
  ensure
    Finance::MarketData::Providers.define_singleton_method(:chain_for, original) if original
  end

  test "both reads are part of the financial query capability" do
    assert_includes Ai::Tools::CAPABILITIES.dig("financial_query", :tools), "billie_account_currencies"
    names = Ai::FinancialReads.definitions.map { |d| d[:name] }
    assert_includes names, "billie_transaction_amounts"
  end
end
