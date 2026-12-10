require "test_helper"

# Net worth counts every currency subledger exactly as the Accounts page shows it (PWA-022):
# Fx::Portfolio takes the non-primary currencies from Amounts::NativeBalances, the one definition of a
# native balance (docs/architecture/multi-currency-ledger.md §4).
class FinanceFxPortfolioSubledgerTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @day = Date.new(2026, 11, 20)
    @profile = Finance::Profile.create!(user: @user, currency: "CNY")
    @store = Finance::Fx::Store.new
    @store.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "CNY" => "7.2", "EUR" => "0.9", "JPY" => "150"},
      provider: "Fixture", effective_on: @day - 30, fetched_at: ((@day - 30).to_time.utc + 3600).iso8601), synchronized_at: Time.now.utc)
  end

  def account(name, type: "checking", currency: "CNY", opening: 0, **rest)
    Finance::BankAccount.create!(user: @user, manual: true, name: name, currency: currency, account_type: type, opening_balance: opening, **rest)
  end

  def entry(account, amount, currency, on: @day, posted: true, **rest)
    t = Finance::Transaction.create!(user: @user, bank_account: account, booked_on: on, description: "ENTRY #{amount} #{currency}", amount: amount,
      source_currency: currency, kind: amount.negative? ? "expense" : "income", category: amount.negative? ? "Shopping" : "Income",
      entry_origin: "manual", **rest)
    t.update_columns(bank_posting_status: "posted", settlement_status: "not_required") if posted
    t
  end

  def pocket(account, currency, amount, on)
    Finance::Fx::Portfolio::Pocket.create!(bank_account: account, currency: currency, amount: amount, observed_on: on)
  end

  def portfolio(on: @day, **options) = Finance::Fx::Portfolio.new(user: @user, on: on).value(to: "CNY", **options)

  def table = Finance::AccountTableData.new(user: @user, profile: @profile, today: @day)

  test "postings after a pocket observation and foreign postings without a pocket move net worth" do
    bank = account("CMB Debit", opening: 10_000)
    wallet = account("Wallet", type: "cash")
    pocket(bank, "USD", 500, @day - 1)
    entry(bank, -50, "USD")
    eur = entry(wallet, -20, "EUR", posted: false)
    assert_equal %w[posted not_required], [eur.bank_posting_status, eur.settlement_status], "a cash entry posts at once"

    result = portfolio
    held = result[:rows].map { |r| [r[:account], r[:original_currency], BigDecimal(r[:original_amount])] }
    assert_equal [[bank.id.to_s, "CNY", 10_000], [bank.id.to_s, "USD", 450], [wallet.id.to_s, "CNY", 0], [wallet.id.to_s, "EUR", -20]].sort, held.sort
    # 10000 + 450 × 7.2 − 20 × 8
    assert_equal "13080.00", result[:totals][:net_worth]
    assert_equal "13080.00", result[:available_funds]
    assert result[:complete]
    # One account: its own subledgers only.
    assert_equal "13240.00", portfolio(account_id: bank.id)[:totals][:net_worth]
    assert_equal "-160.00", portfolio(account_id: wallet.id)[:totals][:net_worth]
    # The day before: the pocket as observed, no later posting.
    assert_equal "13600.00", portfolio(on: @day - 1)[:totals][:net_worth]
  end

  test "a pending or unsettled foreign entry moves neither the subledger nor net worth" do
    card = account("Card", type: "credit_card")
    bank = account("Bank", opening: 1_000)
    pocket(bank, "USD", 100, @day - 5)
    pending = entry(card, -100, "USD", posted: false)
    assert_equal %w[pending unsettled], [pending.bank_posting_status, pending.settlement_status]
    entry(bank, -10, "USD", posted: false)
    assert_equal "1720.00", portfolio[:totals][:net_worth]
    assert_equal [], portfolio[:rows].select { |r| r[:account] == card.id.to_s && r[:original_currency] == "USD" }
  end

  test "Accounts page: the rows' consolidated values add up to the header net worth and to Portfolio's" do
    bank = account("Bank", opening: 10_000)
    savings = account("Savings USD", type: "savings", currency: "USD", opening: 2_000)
    wallet = account("Wallet", type: "cash", opening: 300)
    card = account("Card", type: "credit_card")
    loan = account("Loan", type: "loan", opening: -50_000)
    excluded = account("Excluded", opening: 77, include_in_net_worth: false)
    snapshot = account("Snapshot", type: "savings", opening: 4_000, balance_snapshot: true, opening_balance_on: @day - 10)
    empty = account("Empty")
    Finance::AccountCurrencyLedger.find_or_create_by!(user: @user, bank_account: empty, currency_code: "JPY") { |l| l.status, l.origin = "active", "user" }

    pocket(bank, "USD", 800, @day - 20)
    pocket(bank, "USD", 500, @day - 3)          # the latest observation wins
    pocket(bank, "EUR", 40, @day + 2)           # observed after today: not yet known
    pocket(card, "JPY", -3_000, @day - 2)
    entry(bank, -50, "USD", on: @day - 4)       # before the observation: already in it
    entry(bank, -70, "USD", on: @day - 1)       # after it
    entry(bank, 25, "USD", on: @day + 1)        # future
    entry(bank, -1_200, "CNY", on: @day - 6)
    entry(bank, -30, "USD", posted: false)      # unsettled estimate
    entry(savings, 150, "USD", on: @day - 2)
    entry(savings, -500, "CNY", on: @day - 2)   # opens a CNY subledger on the USD account
    entry(wallet, -20, "EUR")
    entry(wallet, -45, "CNY")
    entry(card, -600, "CNY", on: @day - 8)
    entry(card, -1_500, "JPY", on: @day - 1)
    entry(card, -90, "USD", posted: false)      # pending foreign purchase
    entry(loan, 1_000, "CNY", on: @day - 7)
    entry(excluded, -7, "USD")
    entry(snapshot, -999, "CNY", on: @day - 12) # before the snapshot: inside it
    entry(snapshot, -100, "CNY", on: @day - 1)
    entry(snapshot, -10, "USD", on: @day - 12)  # another currency: its own subledger, whole history
    trashed = entry(wallet, -400, "EUR")
    trashed.update_columns(deleted_at: Time.current)
    replacement = entry(bank, -5, "USD", on: @day - 1)
    superseded = entry(bank, -5_000, "USD", on: @day - 1)
    superseded.update_columns(entry_origin: "receipt", superseded_by_id: replacement.id)
    cancelled = entry(card, -333, "USD", posted: false)
    cancelled.update_columns(bank_posting_status: "cancelled")

    data = table
    rows = data.rows
    by_id = rows.index_by { |r| r[:id] }
    assert rows.all? { |r| r[:consolidated][:complete] }, "every row has a known consolidated value"
    assert_equal [["CNY", "8800.00"], ["USD", "425.00"]], by_id[bank.id.to_s][:currencies].map { |c| c.values_at(:currency, :native_balance) }
    assert_equal [["CNY", "-600.00"], ["JPY", "-4500"]], by_id[card.id.to_s][:currencies].map { |c| c.values_at(:currency, :native_balance) }

    included = rows.select { |r| r[:includeInNetWorth] }
    sum = included.sum { |r| BigDecimal(r[:consolidated][:amount]) }
    header = data.consolidated
    direct = portfolio
    assert header[:complete] && direct[:complete]
    assert_equal direct[:totals][:net_worth], header[:net]
    assert_equal sum, BigDecimal(header[:net])
    assert_equal included.reject { |r| r[:liability] }.sum { |r| BigDecimal(r[:consolidated][:amount]) }, BigDecimal(header[:financial])
    assert_equal(-included.select { |r| r[:liability] }.sum { |r| BigDecimal(r[:consolidated][:amount]) }, BigDecimal(header[:liabilities]))
    # Each account on its own agrees too (the excluded one included).
    rows.each do |row|
      assert_equal row[:consolidated][:amount], portfolio(account_id: row[:id])[:totals][:net_worth], row[:name]
    end
    # Worked by hand: bank 8800 + 425×7.2; savings (2150 USD − 500 CNY); wallet 255 − 20 EUR×8; card −600 − 4500 JPY×0.048;
    # loan −49000; snapshot 3900 − 10 USD×7.2; empty 0.
    assert_equal BigDecimal("8800") + 3060 + 15_480 - 500 + 255 - 160 - 600 - 216 - 49_000 + 3_900 - 72, sum
    assert_equal 0, excluded.reload.balance - 77
  end

  test "an account whose balance is unknown is reported missing, never valued at 0, and its subledgers still count" do
    account("Bank", opening: 1_000)
    unknown = account("Imported", opening: 0, balance_pending: true)
    pocket(unknown, "USD", 100, @day - 2)
    entry(unknown, -10, "USD", on: @day - 1)
    result = portfolio
    refute result[:complete]
    assert_equal 1, result[:missing]
    assert_nil result[:totals], "an incomplete total is not quoted as the net worth"
    # Known part: 1000 CNY + 90 USD × 7.2; the unknown primary balance adds nothing and is counted as missing.
    assert_equal "1648.00", result[:known_totals][:net_worth]
    row = result[:rows].find { |r| r[:account] == unknown.id.to_s && r[:original_currency] == "CNY" }
    assert_nil row[:converted_amount]
    header = Finance::AccountTableData.new(user: @user, profile: @profile, today: @day).consolidated
    refute header[:complete]
    assert_equal 1, header[:unknown], "the Accounts header reports the excluded account"
  end

  test "a NativeBalances of another day is not reused" do
    bank = account("Bank", opening: 0)
    pocket(bank, "USD", 100, @day - 2)
    stale = Finance::Amounts::NativeBalances.new(user: @user, as_of: @day - 5)
    result = Finance::Fx::Portfolio.new(user: @user, on: @day, natives: stale).value(to: "CNY")
    assert_equal "720.00", result[:totals][:net_worth]
  end

  test "a foreign settlement affects a historical position only from its posting date" do
    observed = account("Observed", type: "credit_card", opening: 0)
    unobserved = account("Unobserved", type: "credit_card", opening: 0)
    pocket(observed, "USD", 100, @day - 4)
    [observed, unobserved].each do |card|
      purchase = entry(card, -25, "USD", on: @day - 3, posted: false)
      purchase.update_columns(bank_posting_status: "posted", settlement_status: "settled",
        settled_amount: -25, settled_currency: "USD", settled_on: @day - 1)
    end

    assert_equal "720.00", portfolio(on: @day - 2)[:totals][:net_worth]
    assert_equal "360.00", portfolio(on: @day - 1)[:totals][:net_worth]
  end

  test "each confirmed allocation reaches the foreign position on its own posting day" do
    travel_to @day.noon do
      observed = account("Observed", type: "credit_card")
      unobserved = account("Unobserved", type: "credit_card")
      [observed, unobserved].each do |card|
        purchase = entry(card, -30, "USD", on: @day - 4, posted: false)
        [[@day - 3, -10], [@day, -5], [@day + 1, -15]].each do |date, amount|
          Finance::Settlements::Recorder.attach!(transaction: purchase, currency: "USD", on: date,
            amount: amount, original_portion: amount, final: date > @day)
        end
      end
      pocket(observed, "USD", 100, @day - 2)

      # The observation already includes the first allocation. The second posts today; the third tomorrow.
      assert_equal @day, @user.finance_today
      assert_equal "648.00", portfolio(on: @day - 2)[:totals][:net_worth] # (100 - 10) × 7.2
      assert_equal "576.00", portfolio[:totals][:net_worth] # (95 - 15) × 7.2
      assert_equal BigDecimal("576"), BigDecimal(table.consolidated[:net])
      assert_equal "360.00", portfolio(on: @day + 1)[:totals][:net_worth] # (80 - 30) × 7.2
    end
  end

  test "the subledger tail of every pocket is read in one statement" do
    bank = account("Bank", opening: 100)
    other = account("Other", opening: 100)
    [[bank, "USD"], [bank, "EUR"], [other, "USD"], [other, "JPY"]].each do |a, code|
      pocket(a, code, 10, @day - 2)
      entry(a, -1, code, on: @day - 1)
      entry(a, -4, code, on: @day - 2)
    end
    statements = []
    subscriber = ActiveSupport::Notifications.subscribe("sql.active_record") do |*, payload|
      statements << payload[:sql] if payload[:sql].include?("finance_transactions") && !payload[:name].to_s.match?(/SCHEMA|TRANSACTION/) && !payload[:cached]
    end
    natives = Finance::Amounts::NativeBalances.new(user: @user, as_of: @day).by_account
    ActiveSupport::Notifications.unsubscribe(subscriber)
    assert_equal [9, 9], natives[bank.id].reject(&:primary).map { |r| r.amount.to_i }
    assert_equal [9, 9], natives[other.id].reject(&:primary).map { |r| r.amount.to_i }
    assert_equal 2, statements.size, "posted sums + one tail statement, whatever the number of pockets"
  end
end
