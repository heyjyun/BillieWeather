require "test_helper"

# Required scenarios of the unified multi-currency ledger (docs/architecture/multi-currency-ledger.md).
class FinanceMultiCurrencyLifecycleTest < ActiveSupport::TestCase
  Recorder = Finance::Settlements::Recorder

  setup do
    @user = create(:user)
    @day = Date.new(2026, 11, 20)
    @store = Finance::Fx::Store.new
    sheet(@day - 30, "7.2")
    @card = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB Credit", currency: "CNY", account_type: "credit_card", opening_balance: 0)
    @bank = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB Debit", currency: "CNY", account_type: "checking", opening_balance: 10_000)
  end

  def sheet(on, cny, eur: "0.9")
    s = Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "CNY" => cny, "EUR" => eur, "JPY" => "150", "KWD" => "0.3"},
      provider: "Fixture", effective_on: on, fetched_at: (on.to_time.utc + 3600).iso8601)
    @store.save(s, synchronized_at: Time.now.utc)
    s
  end

  def purchase(amount: -100, currency: "USD", account: @card, on: @day, description: "AMAZON MKTPLACE")
    Finance::Transaction.create!(user: @user, bank_account: account, booked_on: on, description: description, amount: amount,
      source_currency: currency, kind: amount.negative? ? "expense" : "refund", category: "Shopping", entry_origin: "manual")
  end

  def import_csv(rows, account: @card, currency: "CNY", name: "cmb.csv")
    csv = "Date,Description,Amount\n" + rows.map { |r| r.join(",") }.join("\n") + "\n"
    io = StringIO.new(csv)
    io.define_singleton_method(:original_filename) { name }
    Finance::StatementImporter.new(user: @user, file: io, currency: currency, bank_account: account).call
  end

  def valuation(on = @day) = Finance::Fx::Valuation.new(snapshot: @store.latest(on: on), on: on)

  def financial_state
    [Finance::Transaction.where(user_id: @user.id).order(:id).map { |t| t.attributes.except("updated_at") },
      Finance::Settlement.where(user_id: @user.id).order(:id).map(&:attributes),
      Finance::AccountCurrencyLedger.where(user_id: @user.id).order(:id).map(&:attributes),
      Finance::BankAccount.where(user_id: @user.id).order(:id).map { |a| a.attributes.except("updated_at") }]
  end

  test "USD purchase pending on a CNY card displays from the original USD amount and moves no balance" do
    t = purchase
    assert_equal %w[pending unsettled], [t.bank_posting_status, t.settlement_status]
    assert_equal [BigDecimal("-100"), "USD"], [t.original_amount, t.original_currency]
    r = t.resolved_amounts
    assert_nil r[:confirmed]
    assert_equal({amount: "-100.00", currency: "USD"}, r[:estimated])
    cny = Finance::Amounts::Display.convert(r, to: "CNY", valuation: valuation)
    assert_equal ["-720.00", true, true], cny.values_at(:amount, :estimated, :market)
    usd = Finance::Amounts::Display.convert(r, to: "USD", valuation: valuation)
    assert_equal ["-100.00", true, false], usd.values_at(:amount, :estimated, :market)
    assert_equal 0, @card.reload.balance
    refute Finance::AccountCurrencyLedger.exists?(bank_account_id: @card.id, currency_code: "USD"), "a foreign purchase alone never opens a USD subledger"
  end

  test "USD purchase settled in CNY posts the confirmed CNY amount, keeps the original and derives the rate" do
    t = purchase
    settlement = Recorder.attach!(transaction: t, amount: -725, currency: "CNY", on: @day + 3)
    t.reload
    assert_equal %w[posted settled reconciled], [t.bank_posting_status, t.settlement_status, t.reconciliation_status]
    assert_equal [BigDecimal("-100"), "USD", BigDecimal("-100")], [t.original_amount, t.original_currency, t.amount]
    assert_equal ["derived", BigDecimal("7.25"), "USD"], [settlement.rate_source, settlement.effective_fx_rate, settlement.rate_from_currency]
    r = t.resolved_amounts
    assert_equal({amount: "-725.00", currency: "CNY"}, r[:confirmed])
    assert_nil r[:estimated]
    assert_equal({rate: "7.25", from: "USD", to: "CNY", source: "derived"}, r[:effective_rate])
    assert_equal BigDecimal("-725"), @card.reload.balance
    assert_equal "-725.00", Finance::Amounts::Display.convert(r, to: "CNY", valuation: valuation)[:amount]
    usd = Finance::Amounts::Display.convert(r, to: "USD", valuation: valuation)
    assert_equal ["-100.69", false, true], usd.values_at(:amount, :estimated, :market)
  end

  test "USD purchase settled in USD records a USD liability subledger" do
    t = purchase
    Recorder.attach!(transaction: t, amount: -100, currency: "USD", on: @day + 2, bank_reference: "REF-1")
    ledger = Finance::AccountCurrencyLedger.find_by!(bank_account_id: @card.id, currency_code: "USD")
    assert_equal "posting", ledger.origin
    rows = @card.native_balances.to_h { |b| [b[:currency], b[:amount]] }
    assert_equal({"CNY" => 0, "USD" => BigDecimal("-100")}, rows)
    assert_equal 0, @card.reload.balance
  end

  test "daily market rate changes update display only, never confirmed records" do
    t = purchase
    Recorder.attach!(transaction: t, amount: -725, currency: "CNY", on: @day)
    before = financial_state
    first = Finance::Amounts::Display.convert(t.reload.resolved_amounts, to: "USD", valuation: valuation)
    sheet(@day, "7.0")
    second = Finance::Amounts::Display.convert(t.reload.resolved_amounts, to: "USD", valuation: valuation)
    refute_equal first[:amount], second[:amount]
    assert_equal "-103.57", second[:amount]
    assert_equal before, financial_state
  end

  test "partial settlement keeps confirmed and estimated components distinct, then completes" do
    t = purchase
    Recorder.attach!(transaction: t, amount: -435, currency: "CNY", on: @day + 1, original_portion: -60, final: false)
    t.reload
    assert_equal %w[pending partially_settled], [t.bank_posting_status, t.settlement_status]
    r = t.resolved_amounts
    assert_equal({amount: "-435.00", currency: "CNY"}, r[:confirmed])
    assert_equal({amount: "-40.00", currency: "USD"}, r[:estimated])
    assert_equal BigDecimal("-435"), @card.reload.balance
    display = Finance::Amounts::Display.convert(r, to: "CNY", valuation: valuation)
    assert_equal ["-723.00", true], display.values_at(:amount, :estimated)
    Recorder.attach!(transaction: t, amount: -290, currency: "CNY", on: @day + 4)
    t.reload
    assert_equal %w[posted settled], [t.bank_posting_status, t.settlement_status]
    assert_equal BigDecimal("-725"), t.settled_amount
    assert_equal BigDecimal("-725"), @card.reload.balance
  end

  test "unknown portion of a partial settlement makes the estimate incomplete, never zero" do
    t = purchase
    Recorder.attach!(transaction: t, amount: -435, currency: "CNY", on: @day + 1, original_portion: nil, final: false)
    r = t.reload.resolved_amounts
    assert r[:estimate_incomplete]
    assert_nil r[:estimated]
    assert_nil Finance::Amounts::Display.convert(r, to: "CNY", valuation: valuation)[:amount]
  end

  test "one settlement allocated to several transactions does not double count" do
    a = purchase(amount: -30, description: "SHOP A")
    b = purchase(amount: -70, description: "SHOP B")
    Recorder.attach_many!(account: @card, currency: "CNY", on: @day + 2, bank_reference: "BATCH-9",
      parts: [{transaction: a, amount: "-217.5", original_portion: -30}, {transaction: b, amount: "-507.5", original_portion: -70}])
    assert_equal 1, Finance::Settlement.where(user_id: @user.id).count
    assert_equal BigDecimal("-725"), @card.reload.balance
    assert_equal %w[settled settled], [a.reload.settlement_status, b.reload.settlement_status]
  end

  test "mixed settlement currencies for one transaction are refused" do
    t = purchase
    Recorder.attach!(transaction: t, amount: -300, currency: "CNY", on: @day, original_portion: -40, final: false)
    error = assert_raises(Recorder::Error) { Recorder.attach!(transaction: t, amount: -60, currency: "USD", on: @day) }
    assert_equal "mixed_settlement", error.code
  end

  test "missing bank settlement rate is never fabricated" do
    t = Finance::Transaction.create!(user: @user, bank_account: @card, booked_on: @day, description: "HOTEL", amount: -500,
      source_currency: "CNY", kind: "expense", category: "Shopping", entry_origin: "manual", bank_posting_status: "pending", settlement_status: "unsettled")
    s = Recorder.attach!(transaction: t, amount: -500, currency: "CNY", on: @day)
    assert_equal ["none", nil], [s.rate_source, s.effective_fx_rate]
    fee = purchase(amount: -50)
    s2 = Recorder.attach!(transaction: fee, amount: -365, currency: "CNY", on: @day, fee: 3)
    assert_equal ["none", nil], [s2.rate_source, s2.effective_fx_rate], "a separately identified fee blocks derivation"
    disclosed = purchase(amount: -10)
    s3 = Recorder.attach!(transaction: disclosed, amount: "-72.5", currency: "CNY", on: @day, rate: "7.25")
    assert_equal ["disclosed", BigDecimal("7.25")], [s3.rate_source, s3.effective_fx_rate]
  end

  test "missing original currency on an imported row stays unknown" do
    statement = import_csv([["2026-11-21", "FOREIGN POS", "-725.00"]])
    row = statement.transactions.sole
    assert_nil row.original_currency
    r = row.resolved_amounts
    assert_equal "unknown", r[:original][:basis]
    assert_includes r[:warnings], "original_unknown"
    assert_equal({amount: "-725.00", currency: "CNY"}, r[:confirmed])
  end

  test "manual entry then bank statement: the statement row settles the entry, no duplicate expense" do
    t = purchase(description: "AMAZON")
    statement = import_csv([["2026-11-23", "AMAZON", "-725.00"]])
    row = Finance::Transaction.where(statement_id: statement.id).sole
    t.reload
    assert_equal "settled", t.settlement_status
    assert_equal t.id, row.reload.settled_into_id
    assert_equal 1, Finance::Transaction.live.where(user_id: @user.id, kind: "expense").count
    assert_equal BigDecimal("-725"), @card.reload.balance
    link = Finance::TransactionLink.find_by!(link_type: "pending_to_posted", from_transaction_id: t.id)
    assert_equal ["confirmed", row.id], [link.status, link.to_transaction_id]
    spend = Finance::Fx::LedgerValues.new(currency: "CNY", store: @store).sum(Finance::Transaction.included.where(user_id: @user.id))
    assert_equal BigDecimal("-725"), spend
  end

  test "uncertain cross-currency match becomes a suggestion that a person confirms or rejects" do
    t = purchase(description: "BOOKSHOP")
    statement = import_csv([["2026-11-23", "POS 4411 SOMEWHERE", "-722.00"]])
    row = Finance::Transaction.where(statement_id: statement.id).sole
    assert_nil row.settled_into_id
    link = Finance::TransactionLink.find_by!(link_type: "pending_to_posted", from_transaction_id: t.id, status: "suggested")
    assert_equal "suggested", t.reload.reconciliation_status
    Finance::Settlements::Reconciler.new(@user).confirm!(link)
    assert_equal ["settled", t.id], [t.reload.settlement_status, row.reload.settled_into_id]
    assert_equal BigDecimal("-722"), @card.reload.balance
  end

  test "duplicate statement import creates no second posting" do
    purchase(description: "AMAZON")
    import_csv([["2026-11-23", "AMAZON", "-725.00"]], name: "nov.csv")
    assert_raises(Finance::StatementImporter::ImportError) { import_csv([["2026-11-23", "AMAZON", "-725.00"]], name: "nov.csv") }
    assert_equal 1, Finance::Settlement.where(user_id: @user.id).count
    assert_equal BigDecimal("-725"), @card.reload.balance
    t = Finance::Transaction.where(user_id: @user.id, entry_origin: "manual").sole
    row = Finance::Transaction.find_by!(settled_into_id: t.id)
    assert_raises(Recorder::Error) { Recorder.attach!(transaction: t, amount: -725, currency: "CNY", on: @day, source_row: row) }
  end

  test "full reversal restores the entry and the statement row with an audit trail" do
    t = purchase(description: "AMAZON")
    import_csv([["2026-11-23", "AMAZON", "-725.00"]])
    settlement = Finance::Settlement.where(user_id: @user.id).sole
    Recorder.reverse!(settlement)
    t.reload
    assert_equal %w[pending unsettled], [t.bank_posting_status, t.settlement_status]
    assert_nil t.settled_amount
    assert_equal "reversed", settlement.reload.status
    assert_nil settlement.source_transaction.reload.settled_into_id
    assert Finance::AuditEvent.where(user_id: @user.id, action: "unlink", subject_id: t.id.to_s).exists?
    assert_equal BigDecimal("-725"), @card.reload.balance, "the bank row counts again by itself"
  end

  test "partial refund links to the purchase and settles in its own amount" do
    t = purchase
    Recorder.attach!(transaction: t, amount: -725, currency: "CNY", on: @day)
    refund = purchase(amount: 40, description: "AMAZON REFUND")
    Recorder.attach!(transaction: refund, amount: 286, currency: "CNY", on: @day + 5)
    Finance::TransactionLink.create!(user: @user, link_type: "refund_of", from_transaction: refund, to_transaction: t, amount: 286)
    assert_equal BigDecimal("-439"), @card.reload.balance
    assert_equal "7.15", refund.reload.resolved_amounts.dig(:effective_rate, :rate), "the refund keeps its own settlement rate"
  end

  test "CNY repayment of a USD card liability moves balances without an expense" do
    t = purchase
    Recorder.attach!(transaction: t, amount: -100, currency: "USD", on: @day)
    out = Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: @day + 10, description: "CARD REPAYMENT", amount: -725,
      source_currency: "CNY", kind: "card_payment", category: "Transfers", entry_origin: "manual")
    pay = Finance::Transaction.create!(user: @user, bank_account: @card, booked_on: @day + 10, description: "PAYMENT RECEIVED", amount: 100,
      source_currency: "USD", kind: "card_payment", category: "Transfers", entry_origin: "manual", bank_confirmed: true)
    balances = @card.native_balances.to_h { |b| [b[:currency], b[:amount]] }
    assert_equal BigDecimal(0), balances["USD"]
    assert_equal BigDecimal(9275), @bank.reload.balance
    assert_equal BigDecimal(0), Finance::Fx::LedgerValues.new(currency: "CNY", store: @store)
      .sum(Finance::Transaction.included.where(user_id: @user.id, id: [out.id, pay.id]))
  end

  test "shared credit account with several cards has one liability" do
    a = Finance::PaymentInstrument.create!(user: @user, bank_account: @card, last4: "1111", instrument_type: "physical_card")
    b = Finance::PaymentInstrument.create!(user: @user, bank_account: @card, last4: "2222", instrument_type: "virtual_card")
    [a, b].each_with_index do |card, i|
      Finance::Transaction.create!(user: @user, bank_account: @card, payment_instrument: card, booked_on: @day, description: "SHOP #{i}",
        amount: -100, source_currency: "CNY", kind: "expense", category: "Shopping", entry_origin: "manual")
    end
    assert_equal BigDecimal("-200"), @card.reload.balance
    assert_equal 1, Finance::BankAccount.where(user_id: @user.id, account_type: "credit_card").count
    other = Finance::BankAccount.create!(user: @user, manual: true, name: "Other", currency: "CNY", account_type: "credit_card")
    bad = Finance::Transaction.new(user: @user, bank_account: other, payment_instrument: a, booked_on: @day, description: "X", amount: -1,
      kind: "expense", category: "Shopping", entry_origin: "manual")
    refute bad.valid?
  end

  test "a statement of a second card registered on the account resolves to the same account" do
    key = Finance::StatementAccountIdentity.from_details(bank_name: "CMB", account_last4: "2222", account_kind: "credit")[:account_key]
    Finance::PaymentInstrument.create!(user: @user, bank_account: @card, last4: "2222", identity_key: key)
    resolved = Finance::BankAccount.resolve(user: @user, identity: {account_key: key, bank_name: "CMB", account_last4: "2222", account_kind: "credit"})
    assert_equal @card, resolved
  end

  test "multiple currency subledgers give native and consolidated balances" do
    Finance::Fx::Portfolio::Pocket.create!(bank_account: @bank, currency: "USD", amount: 500, observed_on: @day - 1)
    usd = Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: @day, description: "USD WIRE", amount: -50,
      source_currency: "USD", kind: "expense", category: "Shopping", entry_origin: "manual", bank_posting_status: "posted")
    usd.update_columns(bank_posting_status: "posted", settlement_status: "not_required")
    rows = @bank.native_balances.to_h { |b| [b[:currency], b[:amount]] }
    assert_equal({"CNY" => BigDecimal(10000), "USD" => BigDecimal(450)}, rows)
    holdings = @bank.native_balances.map { |b| {account: @bank.id.to_s, currency: b[:currency], amount: b[:amount].to_s("F"), liability: false} }
    assert_equal "13240.00", valuation.position(holdings: holdings, to: "CNY").dig(:totals, :net_worth)
  end

  test "currency display mode and global currency switching never mutate financial data" do
    t = purchase
    Recorder.attach!(transaction: t, amount: -725, currency: "CNY", on: @day)
    before = financial_state
    Finance::AccountDisplayPreference.set!(user: @user, account: @card, mode: "multi")
    Finance::AccountDisplayPreference.set!(user: @user, account: @card, mode: "single")
    %w[USD EUR CNY].each { |code| Finance::Amounts::Display.convert(t.reload.resolved_amounts, to: code, valuation: valuation) }
    assert_equal before, financial_state
    assert_raises(ArgumentError) { Finance::AccountDisplayPreference.set!(user: @user, account: @card, mode: "everything") }
  end

  test "different users keep independent display preferences" do
    other = create(:user)
    Finance::AccountDisplayPreference.create!(user: @user, bank_account: @card, currency_display_mode: "multi")
    Finance::AccountDisplayPreference.create!(user: other, bank_account: @card, currency_display_mode: "single")
    assert_equal({@card.id => "multi"}, Finance::AccountDisplayPreference.modes_for(@user, [@card.id]))
    assert_equal({@card.id => "single"}, Finance::AccountDisplayPreference.modes_for(other, [@card.id]))
  end

  test "cross-tenant settlement is refused by the database" do
    other = create(:user)
    foreign = Finance::BankAccount.create!(user: other, manual: true, name: "x", currency: "CNY", account_type: "checking")
    t = purchase
    ledger = Finance::AccountCurrencyLedger.ensure!(@card, "CNY", origin: "primary")
    assert_raises(ActiveRecord::InvalidForeignKey) do
      Finance::Settlement.transaction(requires_new: true) {
        Finance::Settlement.insert_all!([{user_id: other.id, bank_account_id: foreign.id, account_currency_ledger_id: ledger.id,
                                          settled_amount: -1, settled_currency: "CNY", settlement_date: @day, rate_source: "none", fingerprint: "x" * 64,
                                          status: "confirmed", decided_by: "user", created_at: Time.current, updated_at: Time.current}])
      }
    end
    s = Recorder.attach!(transaction: t, amount: -725, currency: "CNY", on: @day)
    assert_raises(ActiveRecord::InvalidForeignKey) do
      Finance::SettlementAllocation.transaction(requires_new: true) do
        Finance::SettlementAllocation.insert_all!([{user_id: other.id, settlement_id: s.id, transaction_id: purchase(amount: -1).id, settled_amount: -1,
                                                    created_at: Time.current, updated_at: Time.current}])
      end
    end
  end

  test "zero- and three-decimal currencies keep native precision" do
    jpy = Finance::BankAccount.create!(user: @user, manual: true, name: "JPY", currency: "JPY", account_type: "checking")
    t = purchase(amount: -10, currency: "USD", account: jpy)
    s = Recorder.attach!(transaction: t, amount: -1503, currency: "JPY", on: @day)
    assert_equal BigDecimal("150.3"), s.effective_fx_rate
    assert_equal({amount: "-1503", currency: "JPY"}, t.reload.resolved_amounts[:confirmed])
    assert_raises(ActiveRecord::RecordInvalid) { Recorder.attach!(transaction: purchase(amount: -1, account: jpy), amount: "-150.5", currency: "JPY", on: @day) }
    kwd = Finance::BankAccount.create!(user: @user, manual: true, name: "KWD", currency: "KWD", account_type: "checking")
    k = purchase(amount: -10, account: kwd)
    Recorder.attach!(transaction: k, amount: "-3.075", currency: "KWD", on: @day)
    assert_equal({amount: "-3.075", currency: "KWD"}, k.reload.resolved_amounts[:confirmed])
  end

  test "stale or unavailable market rates leave display incomplete, never zero" do
    t = purchase(amount: -10, currency: "CHF")
    display = Finance::Amounts::Display.convert(t.resolved_amounts, to: "CNY", valuation: valuation)
    assert_nil display[:amount]
    refute display[:complete]
  end

  test "credit card overpayment gives a positive liability balance" do
    Finance::Transaction.create!(user: @user, bank_account: @card, booked_on: @day, description: "PAY", amount: 50, source_currency: "CNY",
      kind: "card_payment", category: "Transfers", entry_origin: "manual")
    assert_equal BigDecimal(50), @card.reload.balance
  end

  test "cancelled pending entries never count" do
    t = purchase
    t.update!(bank_posting_status: "cancelled")
    assert_equal 0, Finance::Transaction.included.where(id: t.id).count
    assert_equal 0, @card.reload.balance
    assert_raises(Recorder::Error) { Recorder.attach!(transaction: t, amount: -725, currency: "CNY", on: @day) }
  end

  test "historical spending stays stable when a newer market sheet arrives for a settled entry" do
    t = purchase
    Recorder.attach!(transaction: t, amount: -725, currency: "CNY", on: @day)
    values = -> { Finance::Fx::LedgerValues.new(currency: "USD", store: @store).sum(Finance::Transaction.included.where(user_id: @user.id)) }
    first = values.call
    sheet(@day + 1, "6.5")
    assert_equal first, values.call
  end
end
