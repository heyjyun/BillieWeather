require "test_helper"

# Regressions for the lifecycle defects repaired in WS07 (docs/architecture/transaction-lifecycle.md). Each test
# failed before its repair. Every scenario ends with the invariant checker: no row counts twice or disappears.
class FinanceTransactionLifecycleTest < ActiveSupport::TestCase
  Recorder = Finance::Settlements::Recorder
  LINES = ["WHOLE FOODS MARKET", "2525 Lamar Blvd", "Austin, TX 78705", "11/16/2026 6:42 PM", "ORGANIC BANANAS 1.98", "SUBTOTAL 44.94", "TAX 3.66",
    "TOTAL 48.60", "VISA **** 4821 48.60", "TRANS# 004512"].freeze

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |p| p.currency = "USD" }
    Finance::Profile.where(user_id: @user.id).update_all(currency: "USD")
    @day = Date.new(2026, 11, 16)
    @card = Finance::BankAccount.create!(user: @user, manual: true, name: "Card", currency: "USD", account_type: "credit_card", opening_balance: 0, last4: "4821")
    @ledger = Finance::Ledger.new(@user)
  end

  def import_csv(rows, account: @card, name: "bank-#{SecureRandom.hex(3)}.csv")
    io = StringIO.new("Date,Description,Amount\n" + rows.map { |r| r.join(",") }.join("\n") + "\n")
    io.define_singleton_method(:original_filename) { name }
    importer = Finance::StatementImporter.new(user: @user, file: io, currency: "USD", bank_account: account)
    [importer.call, importer]
  end

  def live = Finance::Transaction.live.where(user_id: @user.id)

  def assert_invariants
    assert_equal [], Finance::LedgerInvariants.new(@user).violations.map(&:to_s)
  end

  def statuses(t) = t.reload.then { |r| [r.bank_posting_status, r.settlement_status, r.reconciliation_status] }

  def receipt_entry
    receipt = Finance::ReceiptIngestion.call(user: @user, source: "app", lines: LINES.map { |t| {text: t, confidence: 0.95} }).receipt
    receipt.update!(bank_account: @card)
    [receipt, Finance::ReceiptReconciler.new(@user).record!(receipt)]
  end

  # PWA-195
  test "an automatic receipt match never sets aside an entry the bank already settled" do
    receipt, entry = receipt_entry
    statement, = import_csv([["2026-11-17", "ZXQ PAYMENT PROCESSOR 5521", "-52.00"]])
    settled_by = statement.transactions.first
    Recorder.attach!(transaction: entry, amount: settled_by.amount, currency: "USD", on: settled_by.booked_on, source_row: settled_by)
    assert_equal entry.id, settled_by.reload.settled_into_id

    import_csv([["2026-11-16", "WHOLEFDS MKT #10234 AUSTIN TX", "-48.60"]])
    bank = @user.finance_transactions.find_by!(original_description: "WHOLEFDS MKT #10234 AUSTIN TX")
    assert_nil entry.reload.superseded_by_id, "the settled entry stays live; the match waits for a person"
    assert_equal "settled", entry.settlement_status
    assert_equal [bank.id, entry.id].sort, live.pluck(:id).sort
    assert_invariants

    # A person confirms the receipt is the other bank row: the settlement is released first, nothing disappears.
    match = receipt.reload.matches.find_by!(transaction_id: bank.id)
    Finance::ReceiptReconciler.new(@user).confirm(match)
    assert_equal bank.id, entry.reload.superseded_by_id
    assert_nil settled_by.reload.settled_into_id, "the bank row that had settled the entry counts again"
    assert_equal 0, Finance::Settlement.confirmed.where(user_id: @user.id).count
    assert_equal [bank.id, settled_by.id].sort, live.pluck(:id).sort
    assert_invariants

    # Undoing the match brings the entry back and offers the released bank row again.
    Finance::ReceiptReconciler.new(@user).undo(match.reload)
    assert_nil entry.reload.superseded_by_id
    assert_equal "suggested", entry.reconciliation_status
    assert_invariants
  end

  test "linking a receipt by hand to another row releases the entry's settlement" do
    receipt, entry = receipt_entry
    statement, = import_csv([["2026-11-17", "ZXQ PAYMENT PROCESSOR 5521", "-52.00"], ["2026-11-30", "ZXQ OTHER STORE", "-48.60"]])
    settled_by, other = statement.transactions.order(:booked_on).to_a
    Recorder.attach!(transaction: entry, amount: settled_by.amount, currency: "USD", on: settled_by.booked_on, source_row: settled_by)
    Finance::ReceiptReconciler.new(@user).link_manually(receipt, other)
    assert_equal [other.id, settled_by.id].sort, live.pluck(:id).sort
    assert_equal BigDecimal("-100.60"), live.sum(:amount)
    assert_invariants
  end

  test "restoring a bank row re-supersedes the receipt entry only after releasing a settlement it received meanwhile" do
    receipt, entry = receipt_entry
    statement, = import_csv([["2026-11-16", "WHOLEFDS MKT #10234 AUSTIN TX", "-48.60"], ["2026-11-17", "ZXQ PAYMENT PROCESSOR 5521", "-52.00"]])
    bank, other = statement.transactions.order(:booked_on).to_a
    assert_equal bank.id, entry.reload.superseded_by_id
    @ledger.delete(bank)
    assert_nil entry.reload.superseded_by_id
    Recorder.attach!(transaction: entry, amount: other.amount, currency: "USD", on: other.booked_on, source_row: other)
    @ledger.restore(bank)
    assert_equal [bank.id, other.id].sort, live.pluck(:id).sort
    assert_equal "matched", receipt.reload.status
    assert_invariants
  end

  test "restoring a receipt entry whose receipt was matched to a bank row meanwhile does not count the purchase twice" do
    receipt, entry = receipt_entry
    @ledger.delete(entry)
    import_csv([["2026-11-16", "WHOLEFDS MKT #10234 AUSTIN TX", "-48.60"]])
    bank = @user.finance_transactions.find_by!(entry_origin: "import")
    Finance::ReceiptReconciler.new(@user).link_manually(receipt.reload, bank) unless receipt.matches.confirmed.exists?
    @ledger.restore(entry)
    assert_equal [bank.id], live.pluck(:id)
    assert_equal bank.id, entry.reload.superseded_by_id
    assert_invariants
  end

  # PWA-199
  test "reversing a settlement restores the lifecycle the entry had before it" do
    entry = @ledger.create(kind: "expense", amount: "40.00", booked_on: @day.iso8601, account_id: @card.id, category: "Shopping", description: "Typed")
    assert_equal %w[posted not_required unreconciled], statuses(entry)
    statement, = import_csv([["2026-11-17", "ZXQ ROW", "-40.00"]])
    row = statement.transactions.first
    Finance::TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted").delete_all
    settlement = Recorder.attach!(transaction: entry, amount: row.amount, currency: "USD", on: row.booked_on, source_row: row)
    assert_equal %w[posted settled reconciled], statuses(entry)
    Recorder.reverse!(settlement)
    assert_equal %w[posted not_required unreconciled], statuses(entry), "a posted entry does not become pending (uncounted in balances)"
    assert_nil entry.settled_amount
    assert_invariants
  end

  test "deleting the statement that settled a posted entry leaves the entry posted" do
    entry = @ledger.create(kind: "expense", amount: "40.00", booked_on: @day.iso8601, account_id: @card.id, category: "Shopping", description: "Typed")
    statement, = import_csv([["2026-11-17", "ZXQ ROW", "-40.00"]])
    Finance::TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted").delete_all
    Recorder.attach!(transaction: entry, amount: -40, currency: "USD", on: @day + 1, source_row: statement.transactions.first)
    before = @card.balance(as_of: @day + 5)
    statement.destroy!
    assert_equal %w[posted not_required], statuses(entry).first(2)
    assert_equal before, @card.balance(as_of: @day + 5), "the entry still moves the balance after its bank row left"
    assert_invariants
  end

  test "a settlement recorded as final stays final when an earlier partial settlement is reversed" do
    cny = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB", currency: "CNY", account_type: "credit_card", opening_balance: 0)
    entry = Finance::Transaction.create!(user: @user, bank_account: cny, booked_on: @day, description: "Hotel", amount: -100,
      source_currency: "USD", kind: "expense", category: "Shopping", entry_origin: "manual")
    assert_equal %w[pending unsettled unreconciled], statuses(entry)
    first = Recorder.attach!(transaction: entry, amount: -300, currency: "CNY", on: @day + 1, original_portion: nil, final: false)
    Recorder.attach!(transaction: entry, amount: -420, currency: "CNY", on: @day + 2, final: true)
    assert_equal %w[posted settled reconciled], statuses(entry)
    Recorder.reverse!(first)
    assert_equal %w[posted settled reconciled], statuses(entry), "the bank's final posting is not reopened for a second settlement"
    assert_equal BigDecimal("-420"), entry.settled_amount
    assert_invariants
  end

  test "an entry awaiting the bank returns to awaiting when its only settlement is reversed" do
    cny = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB", currency: "CNY", account_type: "credit_card", opening_balance: 0)
    entry = Finance::Transaction.create!(user: @user, bank_account: cny, booked_on: @day, description: "Hotel", amount: -100,
      source_currency: "USD", kind: "expense", category: "Shopping", entry_origin: "manual")
    one = Recorder.attach!(transaction: entry, amount: -300, currency: "CNY", on: @day + 1, original_portion: -40, final: false)
    two = Recorder.attach!(transaction: entry, amount: -420, currency: "CNY", on: @day + 2, final: true)
    Recorder.reverse!(one)
    Recorder.reverse!(two)
    assert_equal %w[pending unsettled unreconciled], statuses(entry)
    assert_invariants
  end

  # Pre-Fable review: rows stored before the lifecycle model may be both trashed and superseded. Removing the bank
  # row must still clear the pointer instead of being refused by the choke point.
  test "removing a statement clears a legacy row that is both trashed and superseded by one of its rows" do
    receipt, entry = receipt_entry
    statement, = import_csv([["2026-11-16", "WHOLEFDS MKT #10234 AUSTIN TX", "-48.60"]])
    bank = statement.transactions.first
    assert_equal bank.id, entry.reload.superseded_by_id
    Finance::Transaction.where(id: entry.id).update_all(deleted_at: Time.current)
    statement.reload.destroy!
    assert_nil entry.reload.superseded_by_id
    assert entry.deleted_at, "the legacy row stays in the trash"
    assert receipt.reload
  end

  # Pre-Fable review: trash! marks the row first and then reverses its settlements one at a time; every reversal but
  # the last recomputes a row that is no longer live, which the choke point refused (the delete failed with not_live).
  test "an entry with two partial settlements can be moved to the trash and restored" do
    cny = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB", currency: "CNY", account_type: "credit_card", opening_balance: 0)
    entry = Finance::Transaction.create!(user: @user, bank_account: cny, booked_on: @day, description: "Hotel", amount: -100,
      source_currency: "USD", kind: "expense", category: "Shopping", entry_origin: "manual")
    Recorder.attach!(transaction: entry, amount: -300, currency: "CNY", on: @day + 1, original_portion: -40, final: false)
    Recorder.attach!(transaction: entry, amount: -70, currency: "CNY", on: @day + 3, original_portion: -10, final: false)
    assert_equal %w[pending partially_settled reconciled], statuses(entry)
    @ledger.delete(entry.reload)
    assert entry.reload.deleted_at
    assert_equal 0, Finance::Settlement.confirmed.where(user_id: @user.id).count
    assert_nil entry.settled_amount
    assert_equal %w[pending unsettled unreconciled], statuses(entry)
    assert_invariants
    @ledger.restore(entry)
    assert_nil entry.reload.deleted_at
    assert_invariants
  end

  # PWA-030
  test "re-importing an overlapping statement does not bring back a row the person moved to the trash" do
    statement, = import_csv([["2026-11-03", "ZXQ GROCERY #12", "-120.00"], ["2026-11-09", "ZXQ WIDGETCO", "-80.00"]])
    trashed = statement.transactions.find_by!(original_description: "ZXQ WIDGETCO")
    @ledger.delete(trashed)
    _, importer = import_csv([["2026-11-03", "ZXQ GROCERY #12", "-120.00"], ["2026-11-09", "ZXQ WIDGETCO", "-80.00"], ["2026-11-20", "ZXQ NEW", "-5.00"]])
    assert_equal 2, importer.duplicates_skipped
    assert_equal BigDecimal("-125.00"), live.sum(:amount)
    assert_equal 1, Finance::Transaction.trashed.where(user_id: @user.id).count, "the trashed row is still the only stored copy"
    # Restoring it afterwards counts it once.
    @ledger.restore(trashed)
    assert_equal BigDecimal("-205.00"), live.sum(:amount)
    assert_invariants
  end

  test "a trashed manual entry never hides the bank's own row; a second identical purchase is still new" do
    typed = @ledger.create(kind: "expense", amount: "80.00", booked_on: "2026-11-09", account_id: @card.id, category: "Shopping", description: "ZXQ WIDGETCO")
    @ledger.delete(typed)
    statement, = import_csv([["2026-11-09", "ZXQ WIDGETCO", "-80.00"]])
    assert_equal 1, statement.transactions.count
    @ledger.delete(statement.transactions.first)
    second, importer = import_csv([["2026-11-09", "ZXQ WIDGETCO", "-80.00"], ["2026-11-09", "ZXQ WIDGETCO", "-80.00"]])
    assert_equal 1, importer.duplicates_skipped, "one stored (trashed) bank row explains one incoming row only"
    assert_equal 1, second.transactions.count
    assert_invariants
  end

  # PWA-028
  test "a typed entry and the bank's later row for the same amount are offered for matching instead of counting twice silently" do
    typed = @ledger.create(kind: "expense", amount: "4.50", booked_on: "2026-12-01", account_id: @card.id, category: "Shopping", description: "Coffee")
    statement, = import_csv([["2026-12-02", "SQ *BLUE BOTTLE 1234", "-4.50"], ["2026-12-02", "ZXQ UNRELATED", "-9.99"]])
    row = statement.transactions.find_by!(original_description: "SQ *BLUE BOTTLE 1234")
    link = Finance::TransactionLink.find_by!(user_id: @user.id, link_type: "pending_to_posted", from_transaction_id: typed.id, to_transaction_id: row.id)
    assert_equal "suggested", link.status
    assert_equal %w[posted not_required suggested], statuses(typed), "still posted: a suggestion never changes what counts"
    reconciler = Finance::Settlements::Reconciler.new(@user)
    assert_equal [link.id], reconciler.open_suggestions.map(&:id)
    assert_equal 1, Finance::TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted").count

    reconciler.confirm!(link)
    assert_equal typed.id, row.reload.settled_into_id
    assert_equal %w[posted settled reconciled], statuses(typed)
    assert_equal BigDecimal("-14.49"), live.sum(:amount)
    assert_invariants

    # Reversing it puts both back exactly as they were, and the pair is not suggested again.
    Recorder.reverse!(Finance::Settlement.confirmed.find_by!(user_id: @user.id))
    assert_equal %w[posted not_required unreconciled], statuses(typed)
    assert_equal BigDecimal("-18.99"), live.sum(:amount)
    assert_invariants
  end

  test "a rejected suggestion for a typed entry is remembered and leaves it posted" do
    typed = @ledger.create(kind: "expense", amount: "4.50", booked_on: "2026-12-01", account_id: @card.id, category: "Shopping", description: "Coffee")
    import_csv([["2026-12-02", "SQ *BLUE BOTTLE 1234", "-4.50"]])
    link = Finance::TransactionLink.find_by!(user_id: @user.id, link_type: "pending_to_posted", from_transaction_id: typed.id)
    Finance::Settlements::Reconciler.new(@user).reject!(link)
    assert_equal %w[posted not_required unreconciled], statuses(typed)
    assert_equal 2, live.count
    assert_invariants
  end

  # Recurring occurrence identity (nightly review: the "already posted" guard and the unique index disagreed)
  test "a recurring occurrence the person trashed is not posted again automatically; confirming it restores the entry" do
    today = @user.finance_today
    rule = Finance::RecurringRule.create!(user: @user, name: "Internet", frequency: "monthly", interval: 1, start_on: today,
      template: {"kind" => "expense", "amount" => "60.00", "account_id" => @card.id, "category" => "Shopping", "description" => "Internet",
                 "amount_kind" => "fixed", "recording_method" => "auto_record"})
    assert_equal 1, Finance::RecurringPoster.call(user: @user, today: today, rules: [rule])[:posted]
    posted = @user.finance_transactions.find_by!(recurring_rule_id: rule.id, recurring_on: today)
    @ledger.delete(posted)
    rule.update_columns(next_on: today)

    result = Finance::RecurringPoster.call(user: @user, today: today, rules: [rule.reload])
    assert_equal({posted: 0, failed: []}, result)
    assert posted.reload.deleted_at, "automatic posting leaves the trashed occurrence in the trash"
    assert_operator rule.reload.next_on, :>, today, "the rule moves on instead of retrying the same date forever"

    rule.update_columns(next_on: today)
    result = Finance::RecurringPoster.call(user: @user, today: today, rules: [rule.reload], only_on: today)
    assert_equal 1, result[:posted], "an explicit confirmation of that date brings the entry back"
    assert_nil posted.reload.deleted_at
    assert_equal 1, @user.finance_transactions.where(recurring_rule_id: rule.id, recurring_on: today).count
    assert_invariants
  end

  # Undo of a batch delete goes through the same restore as the trash page.
  test "undoing a batch delete restores receipt and settlement relations like a restore does" do
    receipt, entry = receipt_entry
    statement, = import_csv([["2026-11-16", "WHOLEFDS MKT #10234 AUSTIN TX", "-48.60"]])
    bank = statement.transactions.first
    assert_equal bank.id, entry.reload.superseded_by_id
    @ledger.batch([bank.id], {action: "delete"})
    assert_equal [entry.id], live.pluck(:id)
    batch_id = Finance::AuditEvent.where(user_id: @user.id, action: "delete", subject_id: bank.id.to_s).pick(:batch_id)
    @ledger.undo_batch(batch_id)
    assert_equal [bank.id], live.pluck(:id), "the receipt entry is set aside again"
    assert_equal "matched", receipt.reload.status
    assert_invariants
  end

  # PWA-013
  test "a transaction matched by a forecast assumption can be deleted with its statement" do
    statement, = import_csv([["2026-11-03", "ZXQ GROCERY #12", "-120.00"]])
    row = statement.transactions.first
    snapshot = Finance::ForecastSnapshot.create!(user: @user, generated_at: Time.current, generated_on: @day, days: 30, requested_engine: "linear",
      method: "linear", currency: "USD", balance_available: true, balance_complete: true, has_history: true, data_readiness: "ready")
    assumption = Finance::ForecastAssumption.create!(user: @user, forecast_snapshot: snapshot, kind: "recurring_occurrence",
      expected_on: @day, expected_amount: -120, currency: "USD", status: "unconfirmed")
    assumption.match!(row)
    statement.destroy!
    assert_nil assumption.reload.matched_transaction_id
    assert_equal @user.id, assumption.user_id
  end
end
