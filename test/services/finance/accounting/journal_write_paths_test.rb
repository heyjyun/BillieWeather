require "test_helper"
require "stringio"

# NIGHTLY_REVIEW F2 / PWA-012: one regression test per write path that changes a posted fact of a Business
# book without running a model callback (update_columns, update_all, insert_all!, BulkInsert, delete_all).
# Every test ends with the same check: the live journal is what a full reconciliation of the book would
# produce, so nothing is stale, missing or posted twice (docs/architecture/journal-consistency.md §6).
class FinanceJournalWritePathsTest < ActiveSupport::TestCase
  DAY = Date.new(2026, 11, 16)

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    Finance::Profile.where(user_id: @user.id).update_all(currency: "USD")
    @book = Finance::Book.default_for(@user)
    @book.update!(book_type: "business", base_currency: "USD")
    @bank = @user.finance_bank_accounts.create!(name: "Operating", manual: true, account_type: "checking", currency: "USD")
    @ledger = Finance::Ledger.new(@user)
    @ledger.tree
  end

  def entries = Finance::JournalEntry.where(book_id: @book.id)

  def posted(source) = entries.posted.where(source_type: source.class.name, source_id: source.id).where.not(entry_type: "reversal")

  # {ledger account name => functional balance} of everything in the journal (reversals included, so net).
  def balances
    Finance::JournalLine.joins(:journal_entry, :ledger_account).where(finance_journal_entries: {book_id: @book.id})
      .group("finance_ledger_accounts.name").sum(:functional_amount).reject { |_, value| value.zero? }
  end

  def assert_journal_current(message = nil)
    assert entries.all?(&:balanced?), "every entry balances"
    assert_empty Finance::Accounting::Consistency.drift(@book), "#{message}: the journal differs from a rebuild of its sources"
    live = balances
    count = entries.count
    Finance::Accounting::AutomaticPosting.new(@book).reconcile
    assert_equal count, entries.count, "#{message}: a full reconciliation had something to repair"
    assert_equal live, balances
    assert_empty Finance::JournalDirtySource.where(book_id: @book.id), "#{message}: nothing is left waiting"
  end

  def expense(amount: "30.00", category: "Shopping", account: @bank, on: DAY, description: "Materials")
    @ledger.create(kind: "expense", amount: amount, booked_on: on.iso8601, account_id: account.id, category: category, description: description)
  end

  def import_csv(body, filename: "bank.csv")
    stream = StringIO.new(body)
    stream.define_singleton_method(:original_filename) { filename }
    Finance::StatementImporter.new(user: @user, file: stream, currency: "USD", bank_account: @bank).call
  end

  test "changing the owner of an entry reconciles both Business books" do
    other = create(:onboarded_user, usage_region: "US")
    book = Finance::Book.default_for(other)
    book.update!(book_type: "business", base_currency: "USD")
    bank = other.finance_bank_accounts.create!(name: "Operating", manual: true, account_type: "checking", currency: "USD")
    Finance::Ledger.new(other).tree
    entry = expense
    move = {user_id: other.id, bank_account_id: bank.id, merchant_id: nil}
    entry.update_columns(move)
    assert_empty posted(entry)
    assert_empty Finance::Accounting::Consistency.drift(book)

    Finance::Transaction.where(id: entry.id).update_all(user_id: @user.id, bank_account_id: @bank.id)
    assert_equal 1, posted(entry).count
    assert_empty Finance::Accounting::Consistency.drift(book)

    entry.reload.update!(move)
    assert_empty posted(entry)
    assert_empty Finance::Accounting::Consistency.drift(book)
  end

  test "Ledger#delete removes the posting and #restore posts it again" do
    entry = expense
    assert_equal 1, posted(entry).count
    @ledger.delete(entry)
    assert_equal 0, posted(entry).count, "a trashed expense must leave the trial balance"
    assert_empty balances
    assert_journal_current "delete"
    @ledger.restore(entry.reload)
    assert_equal 1, posted(entry).count
    assert_journal_current "restore"
  end

  test "Ledger#batch delete of several entries" do
    list = [expense, expense(amount: "12.00", description: "Paper")]
    @ledger.batch(list.map(&:id), {action: "delete"})
    assert_empty balances
    assert_journal_current "batch delete"
  end

  test "a receipt entry superseded by its bank row is posted once, and counts again when the bank row leaves" do
    lines = ["WHOLE FOODS MARKET", "2525 Lamar Blvd", "Austin, TX 78705", "11/16/2026 6:42 PM", "ORGANIC BANANAS 1.98", "SUBTOTAL 44.94", "TAX 3.66",
      "TOTAL 48.60", "VISA **** 4821 48.60", "TRANS# 004512"]
    receipt = Finance::ReceiptIngestion.call(user: @user, source: "app", lines: lines.map { |text| {text: text, confidence: 0.95} }).receipt
    Finance::ReceiptReconciler.new(@user).record!(receipt)
    own = receipt.reload.entry
    assert own, "the receipt has its own entry"
    own.update!(bank_account: @bank) if own.bank_account_id.nil?
    assert_equal 1, posted(own).count
    assert_journal_current "receipt entry"
    import_csv("Date,Description,Amount\n2026-11-16,WHOLEFDS MKT #10234 AUSTIN TX,-48.60\n")
    bank = @user.finance_transactions.find_by!(entry_origin: "import")
    assert_equal bank.id, own.reload.superseded_by_id
    assert_equal 0, posted(own).count, "the superseded receipt entry must not stay posted beside the bank row"
    assert_equal 1, posted(bank).count
    assert_journal_current "supersede (link! and carry_original)"

    @ledger.delete(bank)
    assert_nil own.reload.superseded_by_id
    assert_equal 1, posted(own).count, "release_superseded: the receipt entry counts again"
    assert_equal 0, posted(bank).count
    assert_journal_current "release_superseded"

    @ledger.restore(bank.reload)
    assert_equal 0, posted(own.reload).count, "resupersede"
    assert_equal 1, posted(bank).count
    assert_journal_current "resupersede"

    match = Finance::ReceiptMatch.confirmed.find_by!(user_id: @user.id, transaction_id: bank.id)
    Finance::ReceiptReconciler.new(@user).undo(match)
    assert_nil own.reload.superseded_by_id
    assert_equal 1, posted(own).count, "undo of the match"
    assert_journal_current "undo"
  end

  test "removing a statement row releases the receipt entry it superseded (Transaction#release_receipt_evidence)" do
    own = Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: DAY, description: "Receipt", amount: -20,
      source_currency: "USD", kind: "expense", entry_origin: "receipt", category: "Shopping")
    bank = Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: DAY, description: "Bank", amount: -20,
      source_currency: "USD", kind: "expense", entry_origin: "manual", category: "Shopping")
    own.update!(superseded_by_id: bank.id)
    assert_equal 0, posted(own).count
    bank.destroy!
    assert_equal 1, posted(own.reload).count
    assert_journal_current "release_receipt_evidence"
  end

  test "a merchant rule applied to uncategorized rows (Categorizer.update_category) moves their postings" do
    entry = expense(category: nil, description: "ZXQ OUTFITTERS 44")
    entry.update_columns(category: Finance::Transaction::UNCATEGORIZED, user_locked_fields: [])
    Finance::Accounting::AutomaticPosting.new(@book).reconcile
    before = balances
    key = Finance::Categorizer.merchant_key(entry.original_description)
    Finance::Categorizer.apply_rule_to_uncategorized(user: @user, key: key, income: false, category: "Shopping")
    assert_equal "Shopping", entry.reload.category
    assert_not_equal before, balances, "the expense moved to another ledger account"
    assert_journal_current "update_category"
  end

  test "AI categories (Ledger#apply_ai_categories) move the postings" do
    entry = expense(category: nil)
    entry.update_columns(category: Finance::Transaction::UNCATEGORIZED, user_locked_fields: [])
    Finance::Accounting::AutomaticPosting.new(@book).reconcile
    before = balances
    result = @ledger.apply_ai_categories([{ids: [entry.id], category: "Shopping"}])
    assert_equal 1, result[:updated]
    assert_not_equal before, balances
    assert_journal_current "apply_ai_categories"
  end

  test "a bulk category change that changes the kind (Transaction.sync_kinds_for_category!)" do
    entry = Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: DAY, description: "Client", amount: 80,
      source_currency: "USD", kind: "refund", entry_origin: "manual", category: Finance::Transaction::UNCATEGORIZED)
    income = Finance::Category.where(user_id: @user.id, category_kind: "income").order(:id).first
    scope = Finance::Transaction.where(user_id: @user.id, id: entry.id)
    Finance::Transaction.transaction do
      Finance::Transaction.sync_kinds_for_category!(scope, income.name, @user.id)
      scope.update_all(category: income.name)
    end
    assert_equal "income", entry.reload.kind
    assert_journal_current "sync_kinds_for_category!"
  end

  test "moving entries to another category root when a category is removed (Category#remove!)" do
    entry = expense(category: "Shopping")
    roots = Finance::Category.where(user_id: @user.id, parent_id: nil, category_kind: "expense").where.not(name: "Shopping").order(:id)
    target = roots.first
    before = balances
    Finance::Category.where(user_id: @user.id).find_by!(name: "Shopping").remove!(move_to: target.name)
    assert_equal target.name, entry.reload.category
    assert_not_equal before, balances
    assert_journal_current "remove!"
  end

  test "renaming a category (Category.rewrite_name!) keeps the journal current" do
    expense(category: "Shopping")
    assert Finance::Category.where(user_id: @user.id).find_by!(name: "Shopping").rename!("Retail")
    assert_journal_current "rename!"
  end

  test "reassigning a statement to another account moves its rows' postings (Statement#sync_transaction_account)" do
    statement = import_csv("Date,Description,Amount\n2026-11-16,OFFICE DEPOT 114,-48.60\n2026-11-17,STAPLES 22,-12.00\n")
    assert_equal 2, entries.posted.where(source_type: "Finance::Transaction").count, "the import posted its rows"
    other = @user.finance_bank_accounts.create!(name: "Second", manual: true, account_type: "checking", currency: "USD")
    before = balances
    statement.update!(bank_account: other)
    assert_equal [other.id], statement.transactions.distinct.pluck(:bank_account_id)
    assert_not_equal before, balances, "the asset side moved to the other account"
    assert_journal_current "sync_transaction_account"
  end

  test "Ledger#bulk entries and transfers are journaled" do
    card = @user.finance_bank_accounts.create!(name: "Card", manual: true, account_type: "credit_card", currency: "USD")
    @ledger.bulk do
      @ledger.create(kind: "expense", amount: "80.00", booked_on: "2026-10-09", account_id: card.id, category: "Shopping")
      @ledger.create(kind: "income", amount: "2000", booked_on: "2026-10-30", account_id: @bank.id, category: "Income")
      @ledger.create(kind: "transfer", amount: "50", booked_on: "2026-10-28", account_id: @bank.id, to_account_id: card.id)
    end
    assert_equal 2, entries.posted.where(source_type: "Finance::Transaction").count
    assert_equal 1, entries.posted.where(source_type: "Finance::TransactionLink").count
    assert_journal_current "bulk"
  end

  test "an imported receivables history is journaled (ReceivableInvoice.import_histories!)" do
    customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme")
    base = {customer: customer, amount: 100, currency: "USD", issued_on: DAY - 30, due_on: DAY - 10}
    Finance::ReceivableInvoice.import_histories!(user: @user, histories: [
      [base.merge(number: "A-1"), [[:payment, {amount: 40, received_on: DAY - 12}]]],
      [base.merge(number: "A-2"), []]
    ])
    assert_equal 2, entries.posted.where(source_type: "Finance::ReceivableInvoice").count
    assert_equal 1, entries.posted.where(source_type: "Finance::ReceivablePayment").count
    assert_journal_current "import_histories!"
  end

  test "an account whose currency changes re-denominates the postings of its rows" do
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "EUR" => "0.8"}, effective_on: DAY,
      provider: "Fixture", fetched_at: DAY.to_time.utc.iso8601), synchronized_at: Time.current)
    entry = Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: DAY, description: "Undenominated", amount: -8,
      kind: "expense", entry_origin: "manual", category: "Shopping")
    Finance::Transaction.where(id: entry.id).update_all(source_currency: nil)
    entry.reload
    Finance::Accounting::AutomaticPosting.new(@book).reconcile
    assert_equal [BigDecimal(-8), BigDecimal(8)], posted(entry).sole.lines.pluck(:functional_amount).sort
    Finance::BankAccount.where(id: @bank.id).update_all(currency: "EUR")
    assert_equal [BigDecimal(-10), BigDecimal(10)], posted(entry).sole.lines.pluck(:functional_amount).sort
    assert_journal_current "account currency"
    Finance::BankAccount.upsert_all([@bank.reload.attributes.merge("currency" => "USD")])
    assert_equal [BigDecimal(-8), BigDecimal(8)], posted(entry).sole.lines.pluck(:functional_amount).sort
    assert_journal_current "upserted account currency"
  end

  test "a settlement, its reversal and the removal of a settled entry keep the journal current" do
    eur = @user.finance_bank_accounts.create!(name: "Card", manual: true, account_type: "credit_card", currency: "USD")
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "EUR" => "0.8"}, effective_on: DAY,
      provider: "Fixture", fetched_at: DAY.to_time.utc.iso8601), synchronized_at: Time.current)
    entry = Finance::Transaction.create!(user: @user, bank_account: eur, booked_on: DAY, description: "Hotel", amount: -80,
      source_currency: "EUR", kind: "expense", entry_origin: "manual", category: "Shopping")
    assert_equal "unsettled", entry.settlement_status
    assert_equal 0, entries.count, "a pending entry posts nothing"
    settlement = Finance::Settlements::Recorder.attach!(transaction: entry, amount: "-101.00", currency: "USD", on: DAY + 2)
    assert_equal 1, entries.posted.where(source_type: "Finance::Settlement").count
    assert_journal_current "attach!"
    Finance::Settlements::Recorder.reverse!(settlement)
    assert_empty balances
    assert_journal_current "reverse!"
    again = Finance::Settlements::Recorder.attach!(transaction: entry.reload, amount: "-100.00", currency: "USD", on: DAY + 3)
    assert_equal 1, posted(again).count
    assert_journal_current "attach! after a reversal"
    @ledger.delete(entry.reload)
    assert_empty balances
    assert_journal_current "delete of a settled entry"
  end

  test "direct bulk writes on a journal source are tracked without a call at the write site" do
    entry = expense
    other = @user.finance_bank_accounts.create!(name: "Second", manual: true, account_type: "checking", currency: "USD")
    Finance::Transaction.where(user_id: @user.id, id: entry.id).update_all(bank_account_id: other.id)
    assert_journal_current "update_all"
    entry.reload.update_columns(amount: -31)
    assert_equal [BigDecimal(-31), BigDecimal(31)], posted(entry).sole.lines.pluck(:functional_amount).sort
    assert_journal_current "update_columns"
    entry.update_column(:deleted_at, Time.current)
    assert_empty balances
    entry.update_column(:deleted_at, nil)
    row = Finance::Transaction.insert_all!([{user_id: @user.id, bank_account_id: @bank.id, booked_on: DAY, amount: -5, kind: "expense",
      category: "Shopping", entry_origin: "manual", description: "Inserted", original_description: "Inserted", source_currency: "USD",
      created_at: Time.current, updated_at: Time.current}]).rows.flatten.first
    assert_equal 1, entries.posted.where(source_type: "Finance::Transaction", source_id: row).count
    assert_journal_current "insert_all!"
    Finance::Transaction.where(id: row).delete_all
    assert_equal 0, entries.posted.where(source_type: "Finance::Transaction", source_id: row).count
    assert_journal_current "delete_all"
    entry.reload.delete
    assert_empty balances
    assert_journal_current "delete"
  end

  test "a bulk delete reaches the sources the database deletes or rewrites with the rows (ON DELETE CASCADE / SET NULL)" do
    card = @user.finance_bank_accounts.create!(name: "Card", manual: true, account_type: "credit_card", currency: "USD")
    @ledger.create(kind: "transfer", amount: "50", booked_on: DAY.iso8601, account_id: @bank.id, to_account_id: card.id)
    link = Finance::TransactionLink.where(user_id: @user.id).sole
    assert_equal 1, posted(link).count
    Finance::Transaction.where(id: [link.from_transaction_id, link.to_transaction_id].compact).delete_all
    assert_not Finance::TransactionLink.exists?(link.id), "the database removed the link with its rows"
    assert_equal 0, posted(link).count, "the link's posting goes with it"
    assert_journal_current "delete_all of linked rows"

    customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme")
    income = Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: DAY, description: "Acme pays", amount: 40,
      source_currency: "USD", kind: "income", entry_origin: "manual", category: "Income")
    invoice = customer.invoices.create!(user: @user, number: "C-1", amount: 100, currency: "USD", issued_on: DAY - 30, due_on: DAY - 10)
    invoice.record_payment!(amount: 40, received_on: DAY, ledger_transaction_id: income.id)
    payment = invoice.payments.sole
    before = posted(payment).sole.source_fingerprint
    Finance::Transaction.where(id: income.id).delete_all
    assert_nil payment.reload.ledger_transaction_id, "the database cleared the payment's match"
    assert_not_equal before, posted(payment).sole.source_fingerprint, "the payment was posted again without its row"
    assert_journal_current "delete_all of a matched income row"

    Finance::ReceivableInvoice.where(id: invoice.id).delete_all
    assert_not Finance::ReceivablePayment.exists?(payment.id)
    assert_equal 0, posted(payment).count, "the payment's posting goes with the invoice"
    assert_journal_current "delete_all of an invoice with a payment"
  end

  test "deleting an invoice whose payment was matched to an income row posts that row on its own again" do
    customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme")
    income = Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: DAY, description: "Acme pays", amount: 40,
      source_currency: "USD", kind: "income", entry_origin: "manual", category: "Income")
    invoice = customer.invoices.create!(user: @user, number: "M-1", amount: 100, currency: "USD", issued_on: DAY - 30, due_on: DAY - 10)
    invoice.record_payment!(amount: 40, received_on: DAY, ledger_transaction_id: income.id)
    assert_equal 0, posted(income).count, "a matched income row posts through its payment"
    Finance::ReceivableInvoice.where(id: invoice.id).delete_all
    assert_equal 1, posted(income).count, "the row posts its own income once the payment is gone"
    assert_journal_current "invoice delete_all with a matched payment"
  end

  test "the invoice income account follows the income roots, and subtree marking ignores the case of names" do
    customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme")
    invoice = customer.invoices.create!(user: @user, number: "R-1", amount: 100, currency: "USD", issued_on: DAY - 30, due_on: DAY - 10)
    income_account = -> { posted(invoice).sole.lines.joins(:ledger_account).where(finance_ledger_accounts: {account_class: "income"}).sole.ledger_account.system_key }
    categories = Finance::Category.where(user_id: @user.id)
    keyed = categories.find_by!(system_key: Finance::DefaultCategories::INCOME_KEY)
    assert_equal "category:#{keyed.id}", income_account.call
    other = categories.create!(name: "Consulting", category_kind: "income", sort_order: -1)
    categories.where(id: keyed.id).update_all(system_key: nil)
    assert_equal "category:#{other.id}", income_account.call, "the first income root by order now takes invoices"
    assert_journal_current "income root key"

    child = categories.create!(name: "Stationery", parent: categories.find_by!(name: "Shopping"), category_kind: "expense")
    entry = Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: DAY, description: "Pens", amount: -5,
      source_currency: "USD", kind: "expense", entry_origin: "manual", category: "Stationery")
    entry.update_columns(category: "stationery") # stored by older imports; CategoryTree resolves names ignoring case
    target = categories.where(parent_id: nil, category_kind: "expense").where.not(name: "Shopping").order(:id).first
    categories.where(id: child.id).update_all(parent_id: target.id)
    assert_equal "category:#{target.id}", posted(entry).sole.lines.joins(:ledger_account).where(finance_ledger_accounts: {account_class: "expense"}).sole.ledger_account.system_key
    assert_journal_current "lower-case category name"
  end

  test "collection updates and category upserts refresh the affected entries" do
    entry = expense
    @user.finance_transactions.update_all(amount: -55)
    assert_journal_current "has_many update_all"
    categories = Finance::Category.where(user_id: @user.id)
    child = categories.create!(name: "Printer paper", parent: categories.find_by!(name: "Shopping"))
    entry.update!(category: child.name)
    parent = categories.where(parent_id: nil, category_kind: "expense").where.not(name: "Shopping").first!
    categories.upsert_all([{id: child.id, name: child.name, category_kind: "expense", parent_id: parent.id}])
    assert_journal_current "scoped category upsert"
  end

  test "bulk payment rematching refreshes both income rows" do
    customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme")
    invoice = customer.invoices.create!(user: @user, number: "Bulk-1", amount: 100, currency: "USD", issued_on: DAY - 30, due_on: DAY)
    incomes = Array.new(2) do
      Finance::Transaction.create!(user: @user, bank_account: @bank, booked_on: DAY, description: "Acme pays",
        amount: 40, source_currency: "USD", kind: "income", entry_origin: "manual", category: "Income")
    end
    attrs = {user_id: @user.id, invoice_id: invoice.id, amount: 40, received_on: DAY}
    id = Finance::ReceivablePayment.insert_all!([attrs.merge(ledger_transaction_id: incomes.first.id)]).rows.sole.first
    assert_journal_current "bulk payment insert"
    Finance::ReceivablePayment.where(id: id).update_all(ledger_transaction_id: incomes.last.id)
    assert_journal_current "bulk payment update"
    Finance::ReceivablePayment.upsert_all([attrs.merge(id: id, ledger_transaction_id: incomes.first.id)])
    assert_journal_current "bulk payment upsert"
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "EUR" => "0.8"},
      effective_on: DAY - 30, provider: "Fixture", fetched_at: DAY.to_time.utc.iso8601), synchronized_at: Time.current)
    invoice.update_columns(currency: "EUR")
    assert_journal_current "invoice currency used by its payment"
  end

  test "bulk inserts keep the requested result shape and still post each source" do
    rows = Finance::Transaction.where(user_id: @user.id)
    attrs = {bank_account_id: @bank.id, booked_on: DAY, description: "New", original_description: "New", amount: -8,
      source_currency: "USD", kind: "expense", entry_origin: "manual", category: "Shopping"}
    assert_empty rows.insert_all([]).rows
    assert_empty rows.insert_all!([attrs], returning: false).columns
    assert_equal ["uuid"], rows.insert_all!([attrs], returning: [:uuid]).columns
    assert_journal_current "custom returning"
  end

  test "new and renamed categories reclassify existing case-insensitive labels" do
    entry = expense
    entry.update_columns(category: "unlisted")
    categories = Finance::Category.where(user_id: @user.id)
    id = categories.insert_all!([{name: "Unlisted", category_kind: "expense"}]).rows.sole.first
    assert_journal_current "new category matching a previously unmapped name"
    category = categories.find(id)
    category.update!(name: "Renamed")
    assert_journal_current "stored lower-case old name"
    category.update_columns(name: "Unlisted")
    assert_journal_current "restored name"
    category.delete
    assert_journal_current "deleted category"
  end

  test "a display-only bulk write leaves no marker" do
    entry = expense
    assert_no_difference -> { Finance::JournalDirtySource.unscoped.maximum(:id).to_i } do
      Finance::Transaction.where(id: entry.id).update_all(reconciliation_status: "reconciled", updated_at: Time.current)
      entry.update_columns(note: "seen", updated_at: Time.current)
    end
  end

  test "a Personal book writes no markers and no journal" do
    @book.update!(book_type: "personal")
    count = entries.count
    assert_no_difference -> { Finance::JournalDirtySource.unscoped.maximum(:id).to_i } do
      entry = expense(amount: "9.00")
      @ledger.delete(entry)
      Finance::Transaction.where(user_id: @user.id).update_all(category: "Shopping")
    end
    assert_equal count, entries.count
  end

  test "moving a category under another root, or changing a root's kind, moves the postings filed under it" do
    child = Finance::Category.create!(user_id: @user.id, name: "Stationery", parent: Finance::Category.where(user_id: @user.id).find_by!(name: "Shopping"), category_kind: "expense")
    @ledger = Finance::Ledger.new(@user) # the ledger memoizes the category tree; this one knows the new child
    entry = expense(category: "Stationery")
    key = -> { posted(entry).sole.lines.joins(:ledger_account).where(finance_ledger_accounts: {account_class: %w[income expense]}).sole.ledger_account.system_key }
    assert_equal "category:#{child.parent_id}", key.call
    other = Finance::Category.where(user_id: @user.id, parent_id: nil, category_kind: "expense").where.not(name: "Shopping").order(:id).first
    child.move_to!(other)
    assert_equal "category:#{other.id}", key.call, "move_to!"
    assert_journal_current "move_to!"
    child.move_to!(nil)
    assert_equal "category:#{child.id}", key.call, "a category that became a root has its own account"
    assert_journal_current "move_to!(nil)"
    grandchild = Finance::Category.create!(user_id: @user.id, name: "Pens", parent: child, category_kind: "expense")
    entry.update!(category: "Pens")
    Finance::Category.where(id: child.id).update_all(parent_id: other.id)
    assert_equal "category:#{other.id}", key.call, "update_all on the tree reaches the entries of descendants"
    assert_journal_current "category update_all"
    grandchild.update_columns(parent_id: nil)
    assert_equal "category:#{grandchild.id}", key.call, "update_columns on the tree"
    assert_journal_current "category update_columns"
  end
end
