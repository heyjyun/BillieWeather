require "test_helper"

# Regressions found by the independent review of the multi-currency ledger (docs/architecture/multi-currency-ledger.md §10):
# overlapping re-imports, every deletion path, trash/restore, rejected pairs, concurrency, accounting refusals.
class FinanceMultiCurrencyReviewFixesTest < ActiveSupport::TestCase
  Recorder = Finance::Settlements::Recorder
  Reconciler = Finance::Settlements::Reconciler

  setup do
    @user = create(:user)
    @day = Date.new(2026, 11, 20)
    @store = Finance::Fx::Store.new
    @store.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "CNY" => "7.2"}, provider: "Fixture", effective_on: @day - 30,
      fetched_at: ((@day - 30).to_time.utc + 3600).iso8601), synchronized_at: Time.now.utc)
    @card = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB Credit", currency: "CNY", account_type: "credit_card", opening_balance: 0)
  end

  def purchase(amount: -100, currency: "USD", on: @day)
    Finance::Transaction.create!(user: @user, bank_account: @card, booked_on: on, description: "AMAZON MKTPLACE", amount: amount,
      source_currency: currency, kind: "expense", category: "Shopping", entry_origin: "manual")
  end

  def import_csv(rows, name:)
    io = StringIO.new("Date,Description,Amount\n" + rows.map { |r| r.join(",") }.join("\n") + "\n")
    io.define_singleton_method(:original_filename) { name }
    Finance::StatementImporter.new(user: @user, file: io, currency: "CNY", bank_account: @card).call
  end

  def settled_purchase
    entry = purchase
    statement = import_csv([["2026-11-23", "AMAZON", "-725.00"]], name: "nov.csv")
    assert_equal "settled", entry.reload.settlement_status
    [entry, statement, Finance::Settlement.where(user_id: @user.id).sole]
  end

  def spending = Finance::Transaction.included.where(user_id: @user.id).sum(Finance::Amounts::Sql.basis_amount).to_d

  test "an overlapping statement that repeats a settled row is a duplicate, not a second purchase" do
    settled_purchase
    import_csv([["2026-11-23", "AMAZON", "-725.00"], ["2026-11-25", "OTHER", "-1.00"]], name: "nov-dec.csv")
    assert_equal 2, Finance::Transaction.live.where(user_id: @user.id).count
    assert_equal BigDecimal("-726"), @card.reload.balance
    assert_equal BigDecimal("-726"), spending
  end

  test "deleting all financial data succeeds with settlements, subledgers, preferences and journals" do
    settled_purchase
    book = Finance::Book.create!(user: @user, name: "Personal", base_currency: "CNY", default_book: true)
    assert Finance::Accounting::Poster.new(book).post_transaction(Finance::Transaction.live.where(user_id: @user.id).sole).posted?
    Finance::AccountDisplayPreference.set!(user: @user, account: @card, mode: "multi")
    Finance::DataDeletion.call(user: @user)
    [Finance::Settlement, Finance::SettlementAllocation, Finance::AccountCurrencyLedger, Finance::AccountDisplayPreference, Finance::JournalEntry,
      Finance::JournalLine, Finance::LedgerAccount, Finance::Transaction, Finance::BankAccount, Finance::Book].each do |model|
      assert_equal 0, model.where(user_id: @user.id).count, model.name
    end
  end

  test "deleting the statement that evidences a settlement returns the entry to awaiting the bank" do
    entry, statement, settlement = settled_purchase
    statement.reload.destroy!
    entry.reload
    assert_equal %w[pending unsettled], [entry.bank_posting_status, entry.settlement_status]
    assert_nil entry.settled_amount
    settlement.reload
    assert_equal "reversed", settlement.status
    assert_nil settlement.source_transaction_id
    assert_equal BigDecimal(0), @card.reload.balance
  end

  test "hard-deleting a settled entry makes the bank row the record again" do
    entry, _statement, settlement = settled_purchase
    entry.reload.destroy!
    row = Finance::Transaction.where(user_id: @user.id).sole
    assert_nil row.settled_into_id
    assert_equal "reversed", settlement.reload.status
    assert_equal BigDecimal("-725"), @card.reload.balance
    assert_equal BigDecimal("-725"), spending
  end

  test "trashing a settled entry keeps the bank amount; restoring offers the same pair again" do
    entry, _statement, settlement = settled_purchase
    ledger = Finance::Ledger.new(@user)
    ledger.delete(entry)
    assert_equal "reversed", settlement.reload.status
    assert_equal BigDecimal("-725"), @card.reload.balance
    assert_equal BigDecimal("-725"), spending
    ledger.restore(entry.reload)
    assert_equal "suggested", entry.reload.reconciliation_status
    link = Reconciler.new(@user).open_suggestions.sole
    assert_equal entry.id, link.from_transaction_id
    Reconciler.new(@user).confirm!(link)
    assert_equal "settled", entry.reload.settlement_status
    assert_equal BigDecimal("-725"), spending
  end

  test "a reversed pair is never attached again automatically" do
    entry, _statement, settlement = settled_purchase
    row = settlement.source_transaction
    Recorder.reverse!(settlement)
    assert_equal({attached: 0, suggested: 0}, Reconciler.new(@user).after_import([row.id]))
    assert_equal "unsettled", entry.reload.settlement_status
  end

  test "confirming one suggestion closes every other suggestion for the same bank row" do
    entry = purchase
    other = purchase(amount: -100)
    import_csv([["2026-11-22", "AMAZON", "-720.00"]], name: "a.csv")
    assert_equal %w[suggested suggested], [entry.reload, other.reload].map(&:reconciliation_status)
    link = Reconciler.new(@user).open_suggestions.find { |l| l.from_transaction_id == entry.id }
    Reconciler.new(@user).confirm!(link)
    assert_equal "settled", entry.reload.settlement_status
    assert_equal "unreconciled", other.reload.reconciliation_status, "the row is taken; the other entry's suggestion is closed"
    assert_empty Reconciler.new(@user).open_suggestions
  end

  test "rejecting is limited to the owner's open suggestions" do
    purchase
    purchase
    import_csv([["2026-11-22", "AMAZON", "-720.00"]], name: "a.csv")
    link = Reconciler.new(@user).open_suggestions.first
    stranger = create(:user)
    assert_raises(Recorder::Error) { Reconciler.new(stranger).reject!(link) }
    Reconciler.new(@user).reject!(link)
    error = assert_raises(Recorder::Error) { Reconciler.new(@user).reject!(link.reload) }
    assert_equal "not_suggested", error.code
  end

  test "posting as entered confirms the typed amount in its own currency" do
    entry = purchase
    Recorder.confirm_as_entered!(entry)
    entry.reload
    assert_equal %w[posted not_required reconciled], [entry.bank_posting_status, entry.settlement_status, entry.reconciliation_status]
    rows = Finance::Amounts::NativeBalances.new(user: @user).for_account(@card).to_h { |r| [r.currency, r.amount] }
    assert_equal({"CNY" => BigDecimal(0), "USD" => BigDecimal(-100)}, rows)
    assert_equal "user", Finance::AccountCurrencyLedger.find_by!(bank_account: @card, currency_code: "USD").origin
    assert_equal "already_settled", assert_raises(Recorder::Error) { Recorder.confirm_as_entered!(entry) }.code
  end

  test "attach_many applies the same checks as attach" do
    entry, = settled_purchase
    error = assert_raises(Recorder::Error) { Recorder.attach_many!(parts: [{transaction: entry.reload, amount: -725}], currency: "CNY", on: @day + 4, account: @card) }
    assert_equal "already_settled", error.code
    open = purchase
    Recorder.attach!(transaction: open, amount: -360, currency: "CNY", on: @day + 2, original_portion: -50, final: false)
    error = assert_raises(Recorder::Error) { Recorder.attach_many!(parts: [{transaction: open.reload, amount: -50}], currency: "USD", on: @day + 4, account: @card) }
    assert_equal "mixed_settlement", error.code
    stranger_row = Finance::Transaction.create!(user: create(:user), booked_on: @day, description: "x", amount: -1, kind: "expense", category: "Uncategorized", entry_origin: "manual")
    error = assert_raises(Recorder::Error) { Recorder.attach_many!(parts: [{transaction: open, amount: -360}], currency: "CNY", on: @day + 4, account: @card, source_row: stranger_row) }
    assert_equal "wrong_owner", error.code
  end

  test "the amount of a settled entry can no longer be edited" do
    entry, = settled_purchase
    refute entry.reload.update(amount: -200)
    assert entry.errors.of_kind?(:amount, :immutable)
    assert_equal BigDecimal(-100), entry.reload.amount
  end

  test "a concurrent subledger creation does not abort the caller's transaction" do
    Finance::AccountCurrencyLedger.ensure!(@card, "USD", origin: "posting")
    Finance::Transaction.transaction do
      # Simulate the race: the first lookup misses (another session has not committed yet), so create! hits the unique index.
      klass = Finance::AccountCurrencyLedger
      calls = 0
      original = klass.method(:find_by)
      klass.define_singleton_method(:find_by) { |*args, **kw| ((calls += 1) == 1) ? nil : original.call(*args, **kw) }
      # The second insert reaches PostgreSQL's unique index, as it would when the other session commits first.
      klass.define_singleton_method(:create!) do |**attrs|
        insert_all!([attrs.slice(:user_id, :currency_code, :origin).merge(bank_account_id: attrs[:bank_account].id, status: "active", created_at: Time.current, updated_at: Time.current)])
      end
      ledger = begin
        klass.ensure!(@card, "USD", origin: "posting")
      ensure
        klass.singleton_class.remove_method(:find_by)
        klass.singleton_class.remove_method(:create!)
      end
      assert_equal "USD", ledger.currency_code
      assert_equal 1, Finance::AccountCurrencyLedger.where(bank_account_id: @card.id).count, "the transaction is still usable (no InFailedSqlTransaction)"
    end
  end

  test "a currency observation counts a foreign row by its settlement date" do
    Finance::Fx::Portfolio::Pocket.create!(bank_account: @card, currency: "USD", amount: 10, observed_on: @day + 1)
    t = purchase(amount: -20, currency: "USD", on: @day)
    Recorder.confirm_as_entered!(t)
    t.update_columns(settled_on: @day + 2)
    usd = Finance::Amounts::NativeBalances.new(user: @user).for_account(@card).find { |r| r.currency == "USD" }
    assert_equal BigDecimal(-10), usd.amount
  end

  test "accounting refuses a same-currency difference on a link and books a payment at what the bank credited" do
    @store.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "CNY" => "7.2"}, provider: "Fixture", effective_on: @day - 1,
      fetched_at: ((@day - 1).to_time.utc + 3600).iso8601), synchronized_at: Time.now.utc)
    book = Finance::Book.create!(user: @user, name: "Business", base_currency: "CNY", default_book: true, book_type: "business")
    poster = Finance::Accounting::Poster.new(book)
    bank = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB Debit", currency: "CNY", account_type: "checking", opening_balance: 0)
    out = Finance::Transaction.create!(user: @user, bank_account: bank, booked_on: @day, description: "Card payment", amount: -100, kind: "transfer", category: "Uncategorized", entry_origin: "manual")
    into = Finance::Transaction.create!(user: @user, bank_account: @card, booked_on: @day, description: "Card payment", amount: 90, kind: "transfer", category: "Uncategorized", entry_origin: "manual")
    # The link model already refuses this pair; the poster refuses it too for rows written before that rule (legacy data).
    link = Finance::TransactionLink.new(user: @user, link_type: "card_payment", status: "confirmed", decided_by: "user", from_transaction: out, to_transaction: into)
    refute link.valid?
    link.save!(validate: false)
    assert_equal [:unbalanced, :same_currency_difference], poster.post_link(link).then { |r| [r.status, r.reason] }

    customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
    invoice = Finance::ReceivableInvoice.create!(user: @user, customer: customer, amount: 100, currency: "USD", issued_on: @day, due_on: @day + 30)
    # The customer paid USD 100; the CNY account received 730 CNY (the bank's settlement of that USD amount).
    receipt = Finance::Transaction.create!(user: @user, bank_account: bank, booked_on: @day + 5, description: "ACME", amount: 100, source_currency: "USD",
      kind: "income", category: "Income", entry_origin: "manual")
    assert_equal :pending, poster.post_payment(invoice.record_payment!(amount: 100, received_on: @day + 5, ledger_transaction_id: receipt.id)).status,
      "nothing is booked until the bank confirms what it credited"
    Recorder.attach!(transaction: receipt.reload, amount: 730, currency: "CNY", on: @day + 6)
    payment = invoice.payments.sole
    result = poster.post_payment(payment)
    assert_equal :already_posted, result.status
    assert result.entry.balanced?
    lines = result.entry.lines.includes(:ledger_account).map { |l| [l.ledger_account.system_key, l.functional_amount.to_s("F"), l.native_amount.to_s("F"), l.native_currency] }
    bank_line = lines.find { |l| l[3] == "CNY" && l[1] == "730.0" }
    assert bank_line, "the bank leg is the CNY the bank credited: #{lines.inspect}"
    assert_includes lines, ["accounts_receivable", "-720.0", "-100.0", "USD"]
    assert_includes lines, ["realized_fx", "-10.0", "-10.0", "CNY"]
    refute Finance::AccountCurrencyLedger.exists?(bank_account_id: bank.id, currency_code: "USD"), "no fictitious USD position on the CNY account"
  end
end
