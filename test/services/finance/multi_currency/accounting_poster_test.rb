require "test_helper"

# Double-entry accounting (docs/architecture/multi-currency-ledger.md §6): Finance::Accounting::{ChartOfAccounts,
# Poster, Reports}. Functional currency CNY throughout; market sheet USD/CNY 7.2 unless stated.
class FinanceAccountingPosterTest < ActiveSupport::TestCase
  Recorder = Finance::Settlements::Recorder
  Poster = Finance::Accounting::Poster
  Reports = Finance::Accounting::Reports

  setup do
    @user = create(:user)
    @day = Date.new(2026, 11, 20)
    @store = Finance::Fx::Store.new
    sheet(@day - 3, "7.2")
    @book = Finance::Book.create!(user: @user, name: "Personal", base_currency: "CNY", default_book: true)
    @bank = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB Debit", currency: "CNY", account_type: "checking", opening_balance: 0)
    @cny_card = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB Credit", currency: "CNY", account_type: "credit_card", opening_balance: 0)
    @usd_card = Finance::BankAccount.create!(user: @user, manual: true, name: "Chase Sapphire", currency: "USD", account_type: "credit_card", opening_balance: 0)
    @poster = Poster.new(@book)
  end

  def sheet(on, cny)
    s = Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "CNY" => cny, "EUR" => "0.9"},
      provider: "Fixture", effective_on: on, fetched_at: (on.to_time.utc + 3600).iso8601)
    @store.save(s, synchronized_at: Time.now.utc)
    s
  end

  def entry(amount:, account:, currency: nil, kind: nil, category: "Shopping", on: @day, user: @user)
    Finance::Transaction.create!(user: user, bank_account: account, booked_on: on, description: "AMAZON MKTPLACE", amount: amount,
      source_currency: currency || account.currency, kind: kind || (amount.negative? ? "expense" : "income"), category: category, entry_origin: "manual")
  end

  def chart = @poster.chart

  def lines_of(result)
    result.entry.lines.order(:id).map { |l| [l.ledger_account.code, l.functional_amount.to_s("F"), l.native_amount.to_s("F"), l.native_currency] }
  end

  def shopping = chart.category("Shopping", "expense")

  def subledger(account, currency = account.currency) = chart.subledger_for(account, currency).last

  def card_payment(from:, to:, amount:, received:, on: @day + 10)
    Finance::Ledger.new(@user).create(kind: "transfer", amount: amount.to_s, destination_amount: received.to_s, booked_on: on.iso8601,
      account_id: from.id, to_account_id: to.id)
    Finance::TransactionLink.where(user_id: @user.id, link_type: "card_payment").order(:id).last
  end

  test "the default chart is idempotent, keyed by system_key and linked to every currency subledger" do
    Finance::Accounting::ChartOfAccounts.ensure!(@book)
    count = Finance::LedgerAccount.where(book_id: @book.id).count
    Finance::Accounting::ChartOfAccounts.ensure!(@book)
    assert_equal count, Finance::LedgerAccount.where(book_id: @book.id).count
    keys = Finance::LedgerAccount.where(book_id: @book.id).pluck(:system_key)
    assert_includes keys, "realized_fx"
    assert_includes keys, "accounts_receivable"
    assert_includes keys, "opening_balance_equity"
    assert_includes keys, "fees"
    usd = Finance::AccountCurrencyLedger.find_by!(bank_account_id: @usd_card.id, currency_code: "USD")
    account = Finance::LedgerAccount.find(usd.ledger_account_id)
    assert_equal ["liability", "USD", "2100.#{usd.id}"], [account.account_class, account.currency, account.code]
    bank = Finance::AccountCurrencyLedger.find_by!(bank_account_id: @bank.id, currency_code: "CNY")
    assert_equal "asset", Finance::LedgerAccount.find(bank.ledger_account_id).account_class
    assert_equal "expense", Finance::LedgerAccount.find_by!(book_id: @book.id, system_key: "realized_fx").account_class
    assert_equal "expense", shopping.account_class
    assert_equal "uncategorized_expense", chart.category(Finance::Transaction::UNCATEGORIZED, "expense").system_key
  end

  test "USD purchase settled in CNY posts Dr Shopping 725 / Cr Card 725 in CNY, idempotently" do
    t = entry(amount: -100, currency: "USD", account: @cny_card)
    assert_equal :pending, @poster.post_transaction(t).status, "pending posts nothing (cash basis on settlement)"
    assert_equal 0, Finance::JournalEntry.where(book_id: @book.id).count

    Recorder.attach!(transaction: t, amount: -725, currency: "CNY", on: @day + 2)
    result = @poster.post_transaction(t.reload)
    assert_equal :posted, result.status
    e = result.entry
    assert_equal ["settlement", "CNY", @day + 2], [e.entry_type, e.functional_currency, e.recognition_date]
    assert_match(/\Asettlement:/, e.source_key)
    assert_equal [[shopping.code, "725.0", "725.0", "CNY"], [subledger(@cny_card).code, "-725.0", "-725.0", "CNY"]].sort, lines_of(result).sort
    assert e.lines.all? { |l| l.accounting_exchange_rate.nil? }, "native = functional: no rate"

    again = @poster.post_transaction(t.reload)
    assert_equal [:already_posted, e.id], [again.status, again.entry.id]
    assert_equal 1, Finance::JournalEntry.where(book_id: @book.id).count
  end

  test "USD liability repaid with CNY clears the carrying value and realizes the 5 CNY difference, never an expense" do
    purchase = entry(amount: -100, account: @usd_card)
    posted = @poster.post_transaction(purchase)
    assert_equal :posted, posted.status
    card_line = posted.entry.lines.find { |l| l.native_currency == "USD" && l.ledger_account.account_class == "liability" }
    assert_equal [BigDecimal("-720"), BigDecimal("7.2")], [card_line.functional_amount, card_line.accounting_exchange_rate]
    assert_match(/\Afx:[0-9a-f]{64}\z/, card_line.exchange_rate_reference)

    link = card_payment(from: @bank, to: @usd_card, amount: 725, received: 100)
    legs = [link.from_transaction, link.to_transaction]
    assert legs.all? { |leg| @poster.post_transaction(leg).reason == :link_required }, "legs post only through their link"

    result = @poster.post_link(link)
    assert_equal ["repayment", :posted], [result.entry.entry_type, result.status]
    rows = lines_of(result)
    assert_includes rows, [subledger(@usd_card).code, "720.0", "100.0", "USD"]
    assert_includes rows, ["7900", "5.0", "5.0", "CNY"]
    assert_includes rows, [subledger(@bank).code, "-725.0", "-725.0", "CNY"]
    assert_equal 3, rows.size
    expense_accounts = result.entry.lines.map(&:ledger_account).select { |a| a.account_class == "expense" && a.system_key != "realized_fx" }
    assert_empty expense_accounts, "a repayment never posts an expense"
    assert_equal "0.0", result.entry.lines.sum(&:functional_amount).to_s("F")

    trial = Reports.trial_balance(@book, as_of: @day + 30)
    assert trial[:balanced]
    usd_row = trial[:rows].find { |r| r[:code] == subledger(@usd_card).code }
    assert_equal ["0.00", {}], [usd_row[:balance], usd_row[:native]], "liability fully cleared in both currencies"
  end

  test "reversal negates every line, marks the original reversed, and the next post is a new version" do
    t = entry(amount: -50, account: @bank)
    original = @poster.post_transaction(t).entry
    assert_equal "txn:#{t.id}:v1", original.source_key
    reversal = @poster.reverse!(original)
    assert_equal :reversed, reversal.status
    assert_equal ["reversal", original.id], [reversal.entry.entry_type, reversal.entry.reverses_entry_id]
    assert_equal "reversed", original.reload.status
    assert_equal original.lines.map { |l| -l.functional_amount }.sort, reversal.entry.lines.map(&:functional_amount).sort
    assert_equal :already_posted, @poster.reverse!(original).status, "reversing twice is idempotent"
    assert_raises(Poster::Error) { @poster.reverse!(reversal.entry) }

    trial = Reports.trial_balance(@book, as_of: @day)
    assert trial[:rows].all? { |r| r[:balance] == "0.00" }

    corrected = @poster.post_transaction(t)
    assert_equal [:posted, "txn:#{t.id}:v2"], [corrected.status, corrected.entry.source_key]
    refute original.reload.update(memo: "edited"), "posted entries are immutable"
    assert original.errors.of_kind?(:base, :immutable)
    line = corrected.entry.lines.first
    refute line.update(functional_amount: 1), "posted lines are immutable"
    assert line.errors.of_kind?(:base, :immutable)
  end

  test "a reversed settlement reverses its journal entry; opening balances post against equity" do
    t = entry(amount: -100, currency: "USD", account: @cny_card)
    settlement = Recorder.attach!(transaction: t, amount: -725, currency: "CNY", on: @day + 2)
    posted = @poster.post_settlement(settlement).entry
    Recorder.reverse!(settlement)
    result = @poster.post_settlement(settlement.reload)
    assert_equal [:reversed, posted.id], [result.status, result.entry.reverses_entry_id]
    assert_equal "reversed", posted.reload.status
    assert_equal :pending, @poster.post_transaction(t.reload).status

    @bank.update!(opening_balance: 1000)
    opening = @poster.post_opening_balance(@bank, on: @day - 10)
    assert_equal [["3000", "-1000.0", "-1000.0", "CNY"], [subledger(@bank).code, "1000.0", "1000.0", "CNY"]].sort, lines_of(opening).sort
  end

  test "an unbalanced entry is refused before insert" do
    error = assert_raises(Poster::Unbalanced) do
      @poster.post_entry!(source_key: "manual:1", on: @day, lines: [
        {ledger_account: subledger(@bank), functional: "10.00"},
        {ledger_account: chart.system("opening_balance_equity"), functional: "-9.99"}
      ])
    end
    assert_equal "unbalanced", error.code
    assert_equal 0, Finance::JournalEntry.where(book_id: @book.id).count
    ok = @poster.post_entry!(source_key: "manual:1", on: @day, lines: [
      {ledger_account: subledger(@bank), functional: "10.00"}, {ledger_account: chart.system("opening_balance_equity"), functional: "-10.00"}
    ])
    assert_equal :posted, ok.status
  end

  test "a missing market rate refuses to post and invents nothing" do
    euro = Finance::BankAccount.create!(user: @user, manual: true, name: "Revolut", currency: "GBP", account_type: "checking", opening_balance: 0)
    t = entry(amount: -20, account: euro)
    result = @poster.post_transaction(t)
    assert_equal :missing_rate, result.status
    assert_equal 0, Finance::JournalEntry.where(book_id: @book.id).count
    stale = entry(amount: -20, account: @usd_card, on: @day + 60)
    assert_equal :missing_rate, @poster.post_transaction(stale).status, "a sheet older than 7 days is not used"
    assert_equal :posted, @poster.post_transaction(entry(amount: -20, account: @usd_card)).status, "the chart survives a refused post"
  end

  test "business accrual recognizes the invoice before payment and realizes FX on receipt" do
    @book.update!(book_type: "business")
    customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
    invoice = Finance::ReceivableInvoice.create!(user: @user, customer: customer, amount: 100, currency: "USD", issued_on: @day, due_on: @day + 30)
    accrual = @poster.post_invoice(invoice)
    assert_equal ["accrual", @day], [accrual.entry.entry_type, accrual.entry.recognition_date]
    ar = chart.system("accounts_receivable")
    assert_equal [BigDecimal(720), BigDecimal(100)], accrual.entry.lines.where(ledger_account: ar).pick(:functional_amount, :native_amount)
    income = accrual.entry.lines.find { |l| l.functional_amount.negative? }.ledger_account
    assert_equal "income", income.account_class

    before = Reports.trial_balance(@book, as_of: @day + 1)
    assert_equal "720.00", before[:rows].find { |r| r[:code] == ar.code }[:balance], "recognized before any bank receipt"

    sheet(@day + 15, "7.3")
    usd_bank = Finance::BankAccount.create!(user: @user, manual: true, name: "Wise USD", currency: "USD", account_type: "checking", opening_balance: 0)
    receipt = entry(amount: 100, account: usd_bank, kind: "income", category: "Income", on: @day + 20)
    payment = invoice.record_payment!(amount: 100, received_on: @day + 20, ledger_transaction_id: receipt.id)
    assert_equal :receivable_payment, @poster.post_transaction(receipt).reason, "the matched income row is the payment, not more income"
    result = @poster.post_payment(payment)
    assert_equal ["receipt", :posted], [result.entry.entry_type, result.status]
    rows = lines_of(result)
    assert_includes rows, [subledger(usd_bank).code, "730.0", "100.0", "USD"]
    assert_includes rows, [ar.code, "-720.0", "-100.0", "USD"]
    assert_includes rows, ["7900", "-10.0", "-10.0", "CNY"], "an FX gain is a credit to realized FX"
    after = Reports.trial_balance(@book, as_of: @day + 30)
    assert after[:balanced]
    assert_equal "0.00", after[:rows].find { |r| r[:code] == ar.code }[:balance]
  end

  test "reports are stable history: a new FX snapshot changes no posted line" do
    @poster.post_transaction(entry(amount: -100, account: @usd_card))
    link = card_payment(from: @bank, to: @usd_card, amount: 725, received: 100)
    @poster.post_link(link)
    trial = Reports.trial_balance(@book, as_of: @day + 30)
    ledger = Reports.general_ledger(@book, subledger(@usd_card), from: @day - 1, to: @day + 30)
    sheet(@day, "6.5")
    sheet(@day + 10, "8.1")
    fresh = Poster.new(@book)
    assert_equal :already_posted, fresh.post_link(link).status
    assert_equal trial, Reports.trial_balance(@book, as_of: @day + 30)
    assert_equal ledger, Reports.general_ledger(@book, subledger(@usd_card), from: @day - 1, to: @day + 30)
    assert_equal ["-720.00", "0.00"], ledger[:lines].map { |l| l[:balance] }
  end

  test "rounding residues go to realized FX so entries stay exactly balanced" do
    sheet(@day + 1, "7.15")
    t = entry(amount: BigDecimal("-0.10"), currency: "EUR", account: @usd_card)
    Recorder.attach!(transaction: t, amount: BigDecimal("-0.10"), currency: "USD", on: @day + 1, fee: BigDecimal("0.03"))
    result = @poster.post_transaction(t.reload)
    rows = lines_of(result)
    # bank -0.10 USD → -0.715 → -0.72 (half-even); expense 0.07 → 0.5005 → 0.50; fee 0.03 → 0.2145 → 0.21
    assert_includes rows, [subledger(@usd_card).code, "-0.72", "-0.1", "USD"]
    assert_includes rows, [shopping.code, "0.5", "0.07", "USD"]
    assert_includes rows, ["6900", "0.21", "0.03", "USD"]
    assert_includes rows, ["7900", "0.01", "0.01", "CNY"]
    assert result.entry.balanced?
  end

  test "cross-tenant: a poster refuses another person's records and the composite keys refuse foreign accounts" do
    other = create(:user)
    other_account = Finance::BankAccount.create!(user: other, manual: true, name: "Other", currency: "CNY", account_type: "checking", opening_balance: 0)
    other_entry = entry(amount: -5, account: other_account, user: other)
    assert_raises(Poster::Error) { @poster.post_transaction(other_entry) }
    other_book = Finance::Book.create!(user: other, name: "Other", base_currency: "CNY", default_book: true)
    foreign = Finance::Accounting::ChartOfAccounts.new(other_book).subledger_for(other_account, "CNY").last
    assert_raises(Poster::Error) do
      @poster.post_entry!(source_key: "x", on: @day, lines: [{ledger_account: foreign, functional: "1"}, {ledger_account: subledger(@bank), functional: "-1"}])
    end
    assert_raises(ArgumentError) { chart.subledger_for(other_account, "CNY") }

    mine = @poster.post_entry!(source_key: "y", on: @day, lines: [
      {ledger_account: subledger(@bank), functional: "1"}, {ledger_account: chart.system("opening_balance_equity"), functional: "-1"}
    ]).entry
    assert_raises(ActiveRecord::InvalidForeignKey) do
      Finance::JournalLine.insert_all!([{user_id: @user.id, journal_entry_id: mine.id, ledger_account_id: foreign.id,
                                         functional_amount: 1, native_amount: 1, native_currency: "CNY", created_at: Time.current}])
    end
  end
end
