require "test_helper"
require "stringio"

# Seeded random sequences of ledger mutations on a Business book, through the real services (Finance::Ledger,
# statement import, receivables, category changes) and through callback-free writes (update_all, update_columns,
# insert_all!, delete_all). After EVERY step:
#   * no marker is waiting (the journal was brought up to date after the commit),
#   * the journal is structurally sound (balanced entries, one live effect per source, reversals paired, no live
#     posting for a source that is gone, trashed, superseded, pending or settled),
#   * every live posting of a transaction is in the row's own denomination and amount, and its functional amount
#     follows the rate sheet (an oracle stated here, independent of the poster),
# and at the end, and every few steps, the incrementally maintained journal has exactly the live effects of a
# journal rebuilt from nothing (docs/architecture/journal-consistency.md §6).
#
#   JOURNAL_SEEDS=1,2 (default)   JOURNAL_STEPS=40 (default)
#
# A failure names the seed and the step:  JOURNAL_SEEDS=<seed> bundle exec ruby -Itest <this file>
class FinanceJournalConsistencyPropertyTest < ActiveSupport::TestCase
  SEEDS = (ENV["JOURNAL_SEEDS"].presence || "1,2").split(",").map { |seed| Integer(seed.strip) }
  STEPS = Integer(ENV["JOURNAL_STEPS"].presence || 40)
  SKIP = [Finance::Ledger::Invalid, ActiveRecord::RecordInvalid, ActiveRecord::RecordNotFound, ActiveRecord::RecordNotDestroyed,
    Finance::ReceivableInvoice::InvalidOperation, Finance::Category::Invalid].freeze
  TODAY = Date.new(2026, 11, 30)
  CATEGORIES = %w[Shopping Groceries Health Income].freeze
  C = Finance::Accounting::Consistency

  def build(random)
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    Finance::Profile.where(user_id: @user.id).update_all(currency: "USD")
    @book = Finance::Book.default_for(@user)
    @book.update!(book_type: "business", base_currency: "USD")
    # One EUR is two USD on every day of the window, so the oracle below can state functional amounts exactly.
    (0..14).each do |week|
      on = TODAY - 7 * week
      Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "EUR" => "0.5"}, effective_on: on,
        provider: "Fixture", fetched_at: on.to_time.utc.iso8601), synchronized_at: Time.current)
    end
    @accounts = [
      @user.finance_bank_accounts.create!(name: "PT checking", manual: true, account_type: "checking", currency: "USD", opening_balance: 500),
      @user.finance_bank_accounts.create!(name: "PT card", manual: true, account_type: "credit_card", currency: "USD"),
      @user.finance_bank_accounts.create!(name: "PT euro", manual: true, account_type: "checking", currency: "EUR", opening_balance: 100)
    ]
    @ledger = Finance::Ledger.new(@user)
    @ledger.tree
    @ledger.bulk do
      12.times do |index|
        @ledger.create(kind: (index % 5 == 0) ? "income" : "expense", amount: format("%d.%02d", random.rand(1..300), random.rand(0..99)),
          booked_on: (TODAY - random.rand(0..80)).iso8601, account_id: @accounts[index % 3].id, category: (index % 5 == 0) ? "Income" : CATEGORIES[index % 3], description: "PT seed #{index}")
      end
    end
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "PT customer")
    @imports = 0
  end

  def scope = Finance::Transaction.where(user_id: @user.id)

  def manual_ids = scope.where(entry_origin: "manual", deleted_at: nil, superseded_by_id: nil).pluck(:id)

  def trashed_ids = scope.where.not(deleted_at: nil).pluck(:id)

  def steps(random)
    pick = ->(list) { list.sample(random: random) or raise ActiveRecord::RecordNotFound }
    day = -> { (TODAY - random.rand(0..80)).iso8601 }
    amount = -> { format("%d.%02d", random.rand(1..400), random.rand(0..99)) }
    entry = -> { Finance::Transaction.find(pick.call(manual_ids)) }
    {
      "ledger.create expense" => -> { @ledger.create(kind: "expense", amount: amount.call, booked_on: day.call, account_id: pick.call(@accounts).id, category: pick.call(CATEGORIES[0..2])) },
      "ledger.create income" => -> { @ledger.create(kind: "income", amount: amount.call, booked_on: day.call, account_id: pick.call(@accounts).id, category: "Income") },
      "ledger.create transfer (same currency)" => -> { @ledger.create(kind: "transfer", amount: amount.call, booked_on: day.call, account_id: @accounts[0].id, to_account_id: @accounts[1].id) },
      "ledger.bulk" => -> { @ledger.bulk { 3.times { @ledger.create(kind: "expense", amount: amount.call, booked_on: day.call, account_id: pick.call(@accounts).id, category: "Shopping") } } },
      "ledger.update amount" => -> { @ledger.update(entry.call, amount: amount.call) },
      "ledger.update date" => -> { @ledger.update(entry.call, booked_on: day.call) },
      "ledger.update category" => -> { @ledger.update(entry.call, category: pick.call(CATEGORIES[0..2])) },
      "ledger.update account" => -> { @ledger.update(entry.call, account_id: pick.call(@accounts).id) },
      "ledger.delete" => -> { @ledger.delete(entry.call) },
      "ledger.restore" => -> { @ledger.restore(Finance::Transaction.find(pick.call(trashed_ids))) },
      "ledger.purge" => -> { @ledger.purge(Finance::Transaction.find(pick.call(trashed_ids))) },
      "ledger.batch category" => -> { @ledger.batch(manual_ids.sample(4, random: random), {action: "category", value: pick.call(CATEGORIES[0..2])}) },
      "ledger.batch delete" => -> { @ledger.batch(manual_ids.sample(2, random: random), {action: "delete"}) },
      "ledger.adjust_balance" => -> { @ledger.adjust_balance(Finance::BankAccount.find(@accounts[0].id), random.rand(-500..5000), on: TODAY - random.rand(0..30)) },
      "apply_ai_categories" => -> {
        ids = scope.live.where(category: Finance::Transaction::UNCATEGORIZED).pluck(:id).sample(3, random: random)
        @ledger.apply_ai_categories([{ids: ids, category: pick.call(CATEGORIES)}])
      },
      "statement import" => -> {
        rows = Array.new(random.rand(1..4)) { |index| "#{day.call},PT STMT #{@imports += 1} #{index},-#{amount.call}" }
        stream = StringIO.new("Date,Description,Amount\n#{rows.join("\n")}\n")
        stream.define_singleton_method(:original_filename) { "pt-#{random.rand(10**9)}.csv" }
        Finance::StatementImporter.new(user: @user, file: stream, currency: "USD", bank_account: @accounts[0]).call
      },
      "statement to another account" => -> { pick.call(Finance::Statement.where(user_id: @user.id).to_a).update!(bank_account: pick.call(@accounts[0..1])) },
      "category rename" => -> {
        name = pick.call(%w[Shopping Retail])
        Finance::Category.where(user_id: @user.id).find_by!(name: name).rename!((name == "Shopping") ? "Retail" : "Shopping")
      },
      "invoice with payment" => -> {
        invoice = @customer.invoices.create!(user: @user, amount: amount.call, currency: "USD", issued_on: TODAY - random.rand(20..60), due_on: TODAY - 10)
        invoice.record_payment!(amount: (invoice.amount / 2).round(2), received_on: invoice.issued_on + 5) if random.rand < 0.7
      },
      "invoice write-off" => -> { pick.call(Finance::ReceivableInvoice.where(user_id: @user.id, status: "open").to_a).write_off!(on: TODAY - 1) },
      "payment removed" => -> { pick.call(Finance::ReceivablePayment.where(user_id: @user.id).to_a).destroy! },
      "account opening balance" => -> { pick.call(@accounts).update!(opening_balance: random.rand(0..3000)) },
      "update_all category" => -> { scope.where(id: manual_ids.sample(5, random: random)).update_all(category: pick.call(CATEGORIES[0..2])) },
      "update_all kind" => -> { scope.where(id: manual_ids.sample(3, random: random), kind: %w[expense refund]).update_all(kind: pick.call(%w[expense refund ignored])) },
      "update_all amount (SQL string)" => -> { scope.where(id: manual_ids.sample(4, random: random)).where(kind: "expense").update_all("amount = amount - 1.25") },
      "update_all posting status" => -> { scope.where(id: manual_ids.sample(3, random: random)).update_all(bank_posting_status: pick.call(%w[pending posted cancelled])) },
      "update_columns trash" => -> { entry.call.update_columns(deleted_at: Time.current) },
      "update_columns restore" => -> { Finance::Transaction.find(pick.call(trashed_ids)).update_columns(deleted_at: nil) },
      "update_columns supersede" => -> {
        a, b = scope.live.where(kind: "expense").pluck(:id).sample(2, random: random)
        raise ActiveRecord::RecordNotFound unless b
        Finance::Transaction.find(a).update_columns(entry_origin: "receipt", superseded_by_id: b)
      },
      "update_all unsupersede" => -> { scope.where.not(superseded_by_id: nil).limit(2).update_all(superseded_by_id: nil) },
      "insert_all!" => -> {
        now = Time.current
        Finance::Transaction.insert_all!(Array.new(random.rand(1..3)) {
          {user_id: @user.id, bank_account_id: pick.call(@accounts).id, booked_on: day.call, description: "PT raw", original_description: "PT raw",
           amount: -random.rand(1..300), kind: "expense", category: "Shopping", entry_origin: "manual", created_at: now, updated_at: now}
        })
      },
      "delete_all" => -> {
        linked = Finance::TransactionLink.where(user_id: @user.id).pluck(:from_transaction_id, :to_transaction_id).flatten
        ids = scope.where(statement_id: nil, superseded_by_id: nil).where.not(id: scope.where.not(superseded_by_id: nil).select(:superseded_by_id))
          .where.not(id: linked + Finance::ReceivablePayment.where(user_id: @user.id).pluck(:ledger_transaction_id).compact).pluck(:id).sample(2, random: random)
        Finance::AuditEvent.where(subject_type: "Transaction", subject_id: ids.map(&:to_s)).delete_all
        scope.where(id: ids).delete_all
      }
    }
  end

  # Stated from the rows alone. A counted, live, posted row that posts itself has exactly one live entry whose
  # subledger line is the row's amount in the row's denomination, valued at 1 (USD) or 2 (EUR) per unit.
  def assert_postings_follow_rows(context)
    rows = scope.live.where(kind: Finance::Domain::COUNTED_KINDS + %w[adjustment opening_balance], bank_posting_status: %w[posted reversed], settlement_status: "not_required")
      .where.not(amount: 0).where.not(bank_account_id: nil).where.not(id: Finance::ReceivablePayment.where(user_id: @user.id).select(:ledger_transaction_id).where.not(ledger_transaction_id: nil))
    entries = Finance::JournalEntry.posted.where(book_id: @book.id, source_type: "Finance::Transaction").where.not(entry_type: "reversal").includes(lines: :ledger_account).group_by(&:source_id)
    assert_equal rows.pluck(:id).sort, entries.keys.sort, "#{context}: exactly the rows that count are posted"
    rows.includes(:bank_account, :statement).each do |row|
      entry = entries.fetch(row.id).sole
      currency = row.denominated_currency
      line = entry.lines.find { |candidate| candidate.ledger_account.bank_account_id == row.bank_account_id }
      assert line, "#{context}: row #{row.id} is posted to its own account"
      assert_equal [row.amount, currency, row.amount * ((currency == "EUR") ? 2 : 1)], [line.native_amount, line.native_currency, line.functional_amount], "#{context}: row #{row.id}"
      assert_equal row.booked_on, entry.recognition_date, "#{context}: row #{row.id}"
    end
  end

  def check(context, deep:)
    assert_empty Finance::JournalDirtySource.where(book_id: @book.id).pluck(:source_type, :source_id, :last_error), "#{context}: markers left"
    violations = C.violations(@book)
    assert_empty violations.select { |_, list| list.any? }, "#{context}: journal invariants"
    assert_postings_follow_rows(context)
    return unless deep
    assert_empty C.drift(@book), "#{context}: a reconciliation would change something"
    assert_equal C.rebuilt_projection(@book), C.projection(@book), "#{context}: incremental journal differs from a rebuild"
    balance = Finance::JournalLine.joins(:journal_entry).where(finance_journal_entries: {book_id: @book.id}).sum(:functional_amount)
    assert_equal 0, balance, "#{context}: the trial balance sums to zero"
  end

  SEEDS.each do |seed|
    test "seed #{seed}: #{STEPS} random mutations keep the Business journal equal to a rebuild" do
      random = Random.new(seed)
      build(random)
      check("seed #{seed} after the bed", deep: true)
      table = steps(random)
      names = table.keys
      executed = Hash.new(0)
      STEPS.times do |index|
        name = names.sample(random: random)
        begin
          ActiveRecord::Base.transaction(requires_new: true) { table.fetch(name).call }
          executed[name] += 1
        rescue *SKIP
          next # a refused write changes nothing
        end
        check("seed #{seed} step #{index} (#{name})", deep: (index % 8 == 7))
      end
      check("seed #{seed} at the end", deep: true)
      assert_operator executed.size, :>=, [STEPS / 3, 12].min, "the sequence exercised too few kinds of step: #{executed.keys.inspect}"
      assert_operator Finance::JournalEntry.where(book_id: @book.id, entry_type: "reversal").count, :>, 0, "nothing was ever reversed"
    end
  end
end
