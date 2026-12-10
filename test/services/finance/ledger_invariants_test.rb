require "test_helper"

# Generated sequences of lifecycle operations through the real services, with Finance::LedgerInvariants checked
# after every step (docs/architecture/transaction-lifecycle.md §5). A refused operation is a valid outcome; an
# invariant violation or an unexpected exception is a defect. A failure prints the seed and the step log, so the
# sequence can be replayed with LEDGER_INVARIANT_SEEDS=<seed>.
class FinanceLedgerInvariantsTest < ActiveSupport::TestCase
  Recorder = Finance::Settlements::Recorder
  REFUSALS = [Finance::Ledger::Invalid, Recorder::Error, Finance::Lifecycle::Refused, Finance::StatementImporter::ImportError,
    Finance::Settlements::DeviceReview::Invalid, Finance::Settlements::DeviceReview::Stale].freeze
  SEEDS = (ENV["LEDGER_INVARIANT_SEEDS"].presence || "20261210,7,4242").split(",").map(&:to_i).freeze
  STEPS = Integer(ENV.fetch("LEDGER_INVARIANT_STEPS", "45"))
  RECEIPT = ["WHOLE FOODS MARKET", "2525 Lamar Blvd", "Austin, TX 78705", "11/16/2026 6:42 PM", "ORGANIC BANANAS 1.98", "SUBTOTAL 44.94", "TAX 3.66",
    "TOTAL 48.60", "VISA **** 4821 48.60", "TRANS# 004512"].freeze
  AMOUNTS = %w[4.50 12.00 48.60 80.00 120.00].freeze

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |p| p.currency = "USD" }
    Finance::Profile.where(user_id: @user.id).update_all(currency: "USD")
    @day = Date.new(2026, 11, 16)
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "CNY" => "7.2"}, provider: "Fixture",
      effective_on: @day - 30, fetched_at: ((@day - 30).to_time.utc + 3600).iso8601), synchronized_at: Time.now.utc)
    @card = Finance::BankAccount.create!(user: @user, manual: true, name: "Card", currency: "USD", account_type: "credit_card", opening_balance: 0, last4: "4821")
    @checking = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", currency: "USD", account_type: "checking", opening_balance: 1000)
    @cny = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB", currency: "CNY", account_type: "credit_card", opening_balance: 0)
    @ledger = Finance::Ledger.new(@user)
    @receipts = Finance::ReceiptReconciler.new(@user)
    @receipt = Finance::ReceiptIngestion.call(user: @user, source: "app", lines: RECEIPT.map { |t| {text: t, confidence: 0.95} }).receipt
    @receipt.update!(bank_account: @card)
    @receipts.record!(@receipt)
    @rule = Finance::RecurringRule.create!(user: @user, name: "Internet", frequency: "weekly", interval: 1, start_on: @day,
      template: {"kind" => "expense", "amount" => "12.00", "account_id" => @card.id, "category" => "Shopping", "description" => "Internet",
                 "amount_kind" => "fixed", "recording_method" => "auto_record"})
    @imports = 0
  end

  def transactions = Finance::Transaction.where(user_id: @user.id)

  def live = transactions.live

  def pick(scope) = scope.order(:id).to_a.then { |rows| rows[@random.rand(rows.size)] if rows.any? }

  def date = @day + @random.rand(0..6)

  def import(rows, account: @card)
    io = StringIO.new("Date,Description,Amount\n" + rows.map { |r| r.join(",") }.join("\n") + "\n")
    name = "import-#{@imports += 1}.csv"
    io.define_singleton_method(:original_filename) { name }
    Finance::StatementImporter.new(user: @user, file: io, currency: account.currency, bank_account: account).call
  end

  OPERATIONS = {
    typed: -> { @ledger.create(kind: %w[expense expense income].sample(random: @random), amount: AMOUNTS.sample(random: @random), booked_on: date.iso8601,
      account_id: [@card, @checking].sample(random: @random).id, category: "Shopping", description: "Typed #{@random.rand(100)}") },
    foreign: -> { Finance::Transaction.create!(user: @user, bank_account: @cny, booked_on: date, description: "Abroad #{@random.rand(100)}",
      amount: -BigDecimal(AMOUNTS.sample(random: @random)), source_currency: "USD", kind: "expense", category: "Shopping", entry_origin: "manual") },
    transfer: -> { @ledger.create(kind: "transfer", amount: AMOUNTS.sample(random: @random), booked_on: date.iso8601, account_id: @checking.id, to_account_id: @card.id) },
    refund: -> { (expense = pick(live.where(kind: "expense", entry_origin: "manual", bank_account_id: @card.id))) &&
      @ledger.create(kind: "refund", amount: "1.00", booked_on: date.iso8601, account_id: @card.id, refund_of_id: expense.id) },
    edit: -> { (entry = pick(live.where(entry_origin: "manual", kind: %w[expense income]))) && @ledger.update(entry, amount: AMOUNTS.sample(random: @random)) },
    import_usd: -> { import(Array.new(@random.rand(1..3)) { [date.iso8601, ["ZXQ SHOP", "WHOLEFDS MKT #10234 AUSTIN TX", "SQ *BLUE BOTTLE"].sample(random: @random), "-#{AMOUNTS.sample(random: @random)}"] }) },
    import_cny: -> { import([[date.iso8601, "ZXQ ABROAD", "-#{(BigDecimal(AMOUNTS.sample(random: @random)) * BigDecimal("7.2")).round(2).to_s("F")}"]], account: @cny) },
    trash: -> { (entry = pick(live)) && @ledger.delete(entry) },
    restore: -> { (entry = pick(transactions.trashed)) && @ledger.restore(entry) },
    purge: -> { (entry = pick(transactions.trashed.where(entry_origin: %w[manual recurring receipt]))) && @ledger.purge(entry) },
    batch_delete_undo: -> {
      ids = live.order(:id).pluck(:id).sample(2, random: @random)
      next if ids.empty?
      @ledger.batch(ids, {action: "delete"})
      batch = Finance::AuditEvent.where(user_id: @user.id, action: "delete", subject_id: ids.first.to_s).order(:id).last&.batch_id
      @ledger.undo_batch(batch) if batch && @random.rand(2).zero?
    },
    confirm_suggestion: -> { (link = pick(Finance::TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted", status: "suggested"))) &&
      Finance::Settlements::Reconciler.new(@user).confirm!(link) },
    reject_suggestion: -> { (link = pick(Finance::TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted", status: "suggested"))) &&
      Finance::Settlements::Reconciler.new(@user).reject!(link) },
    settle_by_hand: -> { (entry = pick(live.pending_settlement.where(bank_account_id: @cny.id))) &&
      Recorder.attach!(transaction: entry, amount: (entry.amount * 7).round(2), currency: "CNY", on: date, final: @random.rand(3) > 0,
        original_portion: (@random.rand(2).zero? ? nil : :auto)) },
    settle_with_row: -> {
      entry = pick(live.where(entry_origin: "manual", settlement_status: %w[not_required unsettled], bank_account_id: [@card.id, @cny.id])) or next
      row = pick(live.where.not(statement_id: nil).where(bank_account_id: entry.bank_account_id, settlement_status: "not_required")) or next
      next unless row.amount.negative? == entry.amount.negative?
      Recorder.attach!(transaction: entry, amount: row.amount, currency: row.denominated_currency, on: row.booked_on, source_row: row)
    },
    post_as_entered: -> { (entry = pick(live.pending_settlement)) && Recorder.confirm_as_entered!(entry) },
    reverse: -> { (settlement = pick(Finance::Settlement.confirmed.where(user_id: @user.id))) && Recorder.reverse!(settlement) },
    receipt_link: -> { (row = pick(live.where.not(statement_id: nil).where(kind: %w[expense refund income]))) && @receipts.link_manually(@receipt, row) },
    receipt_undo: -> { (match = pick(Finance::ReceiptMatch.confirmed.where(user_id: @user.id))) && @receipts.undo(match) },
    receipt_confirm: -> { (match = pick(Finance::ReceiptMatch.suggested.where(user_id: @user.id))) && @receipts.confirm(match) },
    receipt_reject: -> { (match = pick(Finance::ReceiptMatch.suggested.where(user_id: @user.id))) && @receipts.reject(match) },
    receipt_record: -> { @receipts.record!(@receipt) },
    destroy_statement: -> { (statement = pick(Finance::Statement.where(user_id: @user.id))) && @random.rand(3).zero? && statement.destroy! },
    recurring_post: -> { Finance::RecurringPoster.call(user: @user, today: @day + @random.rand(0..20), rules: [@rule.reload]) },
    recurring_confirm: -> { Finance::RecurringPoster.call(user: @user, today: @day + 21, rules: [@rule.reload], only_on: @day + 7 * @random.rand(0..2)) },
    recurring_rewind: -> { @rule.update_columns(next_on: @day) }
  }.freeze

  def run_sequence(seed)
    @random = Random.new(seed)
    log = []
    STEPS.times do |step|
      name = OPERATIONS.keys.sample(random: @random)
      outcome = begin
        ActiveRecord::Base.transaction(requires_new: true) { instance_exec(&OPERATIONS.fetch(name)) }
        "ok"
      rescue *REFUSALS => error
        # Moving a live row to the trash has no guard a person could fail: a refusal there is a defect (pre-Fable
        # review: trashing an entry with two settlements was refused as not_live and logged as a valid outcome).
        flunk "seed #{seed}: trashing a live row was refused at step #{step}: #{error.class}: #{error.message}\n#{log.last(25).join("\n")}" if name == :trash
        "refused #{error.message.first(60)}"
      end
      log << "#{step} #{name}: #{outcome}"
      found = Finance::LedgerInvariants.new(@user).violations
      flunk "seed #{seed}: invariant violated after step #{step} (#{name})\n#{found.map(&:to_s).join("\n")}\n#{log.last(25).join("\n")}" if found.any?
    end
    log
  rescue Minitest::Assertion
    raise
  rescue => error
    flunk "seed #{seed}: #{error.class}: #{error.message.first(300)}\n#{error.backtrace.grep(/app\//).first(6).join("\n")}\n#{log.last(25).join("\n")}"
  end

  SEEDS.each do |seed|
    test "generated lifecycle sequence keeps every ledger invariant (seed #{seed})" do
      log = run_sequence(seed)
      assert_operator log.count { |line| line.end_with?("ok") }, :>, STEPS / 3, "most generated operations applied:\n#{log.join("\n")}"
    end
  end

  test "the checker reports each kind of damage it is meant to catch" do
    typed = @ledger.create(kind: "expense", amount: "40.00", booked_on: @day.iso8601, account_id: @card.id, category: "Shopping", description: "Typed")
    row = import([[@day.iso8601, "ZXQ ROW", "-40.00"]]).transactions.first
    Recorder.attach!(transaction: typed, amount: row.amount, currency: "USD", on: row.booked_on, source_row: row)
    check = ->(code) { Finance::LedgerInvariants.new(@user).violations.map(&:code).include?(code) }
    damage = lambda do |code, &block|
      ActiveRecord::Base.transaction(requires_new: true) do
        block.call
        assert check.call(code), "#{code} was not reported"
        raise ActiveRecord::Rollback
      end
    end
    assert_equal [], Finance::LedgerInvariants.new(@user).violations
    # Each line writes the damage the way a defect would: straight to the columns.
    damage.call(:not_live_but_settled) { transactions.where(id: typed.id).update_all(deleted_at: Time.current) }
    damage.call(:presence_ambiguous) { transactions.where(id: row.id).update_all(deleted_at: Time.current) }
    damage.call(:retired_invalid) { Finance::Settlement.where(user_id: @user.id).update_all(status: "reversed") }
    damage.call(:settlement_evidence_live) { transactions.where(id: row.id).update_all(settled_into_id: nil) }
    damage.call(:settlement_cache) { transactions.where(id: typed.id).update_all(settled_amount: -39) }
    damage.call(:settlement_cache) { transactions.where(id: typed.id).update_all(settlement_status: "not_required") }
    damage.call(:settlement_status_pair) { transactions.where(id: typed.id).update_all(bank_posting_status: "pending") }
    damage.call(:settlement_unbalanced) { Finance::SettlementAllocation.where(user_id: @user.id).update_all(settled_amount: -1) }
    second = @ledger.create(kind: "expense", amount: "40.00", booked_on: @day.iso8601, account_id: @card.id, category: "Shopping", description: "Second")
    damage.call(:settlement_link) { Finance::TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted").update_all(from_transaction_id: second.id) }
    entry = @receipt.reload.entry
    # The database already refuses a superseded row that is not a receipt entry (finance_transactions_superseded_receipt_only),
    # so the damage the checker must catch is a receipt entry left superseded by a row that went to the trash.
    damage.call(:superseded_invalid) do
      transactions.where(id: second.id).update_all(deleted_at: Time.current)
      transactions.where(id: entry.id).update_all(superseded_by_id: second.id)
    end
    damage.call(:superseded_without_match) { transactions.where(id: entry.id).update_all(superseded_by_id: typed.id) }
    damage.call(:receipt_counted_twice) do
      other = import([[@day.iso8601, "ZXQ ELSE", "-48.60"]]).transactions.first
      Finance::ReceiptMatch.where(user_id: @user.id).delete_all
      Finance::ReceiptMatch.create!(user: @user, receipt: @receipt, transaction_id: other.id, status: "confirmed", level: "manual", score: 0, reasons: [], decided_by: "user", decided_at: Time.current)
      transactions.where(id: entry.id).update_all(superseded_by_id: nil)
    end
    # foreign_reference is not damaged here: the composite owner foreign keys already refuse such a write.
    assert_raises(Finance::LedgerInvariants::Violated) do
      transactions.where(id: row.id).update_all(settled_into_id: nil)
      Finance::LedgerInvariants.new(@user).check!
    end
  end

  test "one person's damage is never reported for another" do
    other = create(:onboarded_user, usage_region: "US")
    typed = @ledger.create(kind: "expense", amount: "40.00", booked_on: @day.iso8601, account_id: @card.id, category: "Shopping", description: "Typed")
    transactions.where(id: typed.id).update_all(settlement_status: "settled")
    assert_equal [:settlement_cache], Finance::LedgerInvariants.new(@user).violations.map(&:code)
    assert_equal [], Finance::LedgerInvariants.new(other).violations
  end
end
