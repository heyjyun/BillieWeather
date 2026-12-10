require "test_helper"

# The journal outbox (docs/architecture/journal-consistency.md): durability across a lost job, a deadlock, a
# killed drain and a source that cannot be posted; idempotent processing; the sweep and the audit.
# A03-A15-01, A03-A15-02 / PWA-012.
class FinanceJournalOutboxTest < ActiveSupport::TestCase
  DAY = Date.new(2026, 11, 16)
  Killed = Class.new(Exception) # not a StandardError: what a process that is stopped mid-way looks like to the code

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    @book = Finance::Book.default_for(@user)
    @book.update!(book_type: "business", base_currency: "USD")
    @bank = @user.finance_bank_accounts.create!(name: "Operating", manual: true, account_type: "checking", currency: "USD")
    @outbox = Finance::Accounting::Outbox
  end

  def markers = Finance::JournalDirtySource.where(book_id: @book.id)

  def entries = Finance::JournalEntry.where(book_id: @book.id)

  def posted(source) = entries.posted.where(source_type: source.class.name, source_id: source.id).where.not(entry_type: "reversal")

  def expense(amount = -30, **attributes)
    Finance::Transaction.create!({user: @user, bank_account: @bank, booked_on: DAY, description: "Materials", amount: amount,
      source_currency: "USD", kind: "expense", entry_origin: "manual", category: "Shopping"}.merge(attributes))
  end

  # Replaces a singleton or instance method for the block, without a mocking library.
  def replacing(target, name, implementation)
    original = target.instance_method(name)
    target.define_method(name, implementation)
    yield
  ensure
    target.define_method(name, original)
  end

  def without_delivery(error = nil, &block)
    replacing(Finance::AccountingPostJob.singleton_class, :perform_later, ->(*) { raise error if error }, &block)
  end

  def assert_consistent
    assert_empty Finance::Accounting::Consistency.drift(@book)
    assert_empty Finance::Accounting::Consistency.violations(@book).values.flatten
  end

  test "a write whose job is never enqueued keeps its marker, and the sweep posts it" do
    entry = nil
    without_delivery { entry = expense }
    assert_equal 0, entries.count, "nothing was posted: the process died between the commit and the job"
    assert_equal [["Finance::Transaction", entry.id]], markers.pluck(:source_type, :source_id)
    result = @outbox.sweep
    assert_equal 1, result[:books]
    assert_equal 1, posted(entry).count
    assert_empty markers
    assert_consistent
  end

  test "an enqueue that raises never fails the committed write (inline adapter, NotImplementedError is a ScriptError)" do
    [NotImplementedError.new("Use a queueing backend to enqueue jobs in the future"), RuntimeError.new("queue down")].each do |error|
      entry = nil
      assert_nothing_raised { without_delivery(error) { entry = expense } }
      assert entry.persisted?
      assert_equal 1, markers.where(source_id: entry.id).count
    end
    @outbox.sweep
    assert_equal 2, entries.posted.count
    assert_empty markers
  end

  test "a deadlock while posting is retried at once; one that persists leaves a marker with a retry time and the write succeeds" do
    calls = 0
    original = Finance::Accounting::AutomaticPosting.instance_method(:refresh)
    flaky = lambda do |type, id|
      calls += 1
      raise ActiveRecord::Deadlocked, "deadlock detected" if calls == 1
      original.bind_call(self, type, id)
    end
    entry = nil
    replacing(Finance::Accounting::AutomaticPosting, :refresh, flaky) { assert_nothing_raised { entry = expense } }
    assert_equal 2, calls
    assert_equal 1, posted(entry).count
    assert_empty markers

    other = nil
    always = ->(*) { raise ActiveRecord::Deadlocked, "deadlock detected" }
    replacing(Finance::Accounting::AutomaticPosting, :refresh, always) { assert_nothing_raised { other = expense(-12) } }
    marker = markers.sole
    assert_equal [other.id, 1, "ActiveRecord::Deadlocked"], [marker.source_id, marker.attempts, marker.last_error]
    assert marker.retry_at > Time.current
    assert_equal 0, @outbox.sweep[:books], "not due yet"
    travel_to(marker.retry_at + 1.second) { assert_equal 1, @outbox.sweep[:processed] }
    assert_equal 1, posted(other).count
    assert_consistent
  end

  test "a drain that is killed mid-way keeps the markers it had not finished, and the next drain completes" do
    list = nil
    without_delivery { list = Array.new(5) { |index| expense(-10 - index, booked_on: DAY + index) } }
    assert_equal 5, markers.count
    calls = 0
    original = Finance::Accounting::AutomaticPosting.instance_method(:refresh)
    dying = lambda do |type, id|
      calls += 1
      raise Killed if calls == 3
      original.bind_call(self, type, id)
    end
    replacing(Finance::Accounting::AutomaticPosting, :refresh, dying) { assert_raises(Killed) { @outbox.drain(@book) } }
    assert_equal list.first(2).map(&:id), entries.posted.order(:source_id).pluck(:source_id), "the first two were posted, oldest first"
    assert_equal list.last(3).map(&:id).sort, markers.pluck(:source_id).sort, "the others are still waiting"
    assert_equal [0], markers.distinct.pluck(:attempts), "a kill is not a failed attempt"
    assert_equal({processed: 3, failed: 0}, @outbox.drain(@book))
    assert_equal 5, entries.posted.count
    assert_empty markers
    assert_consistent
  end

  test "a crash after the journal was written but before the marker was removed posts nothing twice" do
    entry = nil
    without_delivery { entry = expense }
    Finance::Accounting::AutomaticPosting.new(@book).refresh("Finance::Transaction", entry.id)
    assert_equal 1, markers.count
    3.times { @outbox.drain(@book) }
    assert_equal 1, entries.count
    assert_empty markers
  end

  test "several markers for one source, and a marker written while the source is being posted, post it once per state" do
    entry = nil
    without_delivery do
      entry = expense
      entry.update!(amount: -31)
      entry.update_columns(amount: -32)
      Finance::Transaction.where(id: entry.id).update_all(amount: -33)
    end
    assert_equal 4, markers.count
    calls = 0
    original = Finance::Accounting::AutomaticPosting.instance_method(:refresh)
    racing = lambda do |type, id|
      calls += 1
      # Another writer commits a change, with its marker, after this drain read its batch.
      Finance::Transaction.where(id: id).update_all(amount: -34) if calls == 1
      original.bind_call(self, type, id)
    end
    without_delivery { replacing(Finance::Accounting::AutomaticPosting, :refresh, racing) { @outbox.drain(@book) } }
    assert_equal 2, calls, "the four old markers were one unit of work; the late marker was processed after it"
    assert_equal [BigDecimal(-34), BigDecimal(34)], posted(entry).sole.lines.pluck(:functional_amount).sort
    assert_equal 1, entries.count, "the first pass already read the committed amount, so the second found nothing to change"
    assert_empty markers
  end

  test "a source that cannot be posted waits with a growing delay and never blocks the others" do
    bad = good = nil
    without_delivery do
      bad = expense(-10)
      good = expense(-20, booked_on: DAY + 1)
    end
    original = Finance::Accounting::AutomaticPosting.instance_method(:refresh)
    poison = lambda do |type, id|
      raise Finance::Accounting::Poster::Unbalanced if id == bad.id
      original.bind_call(self, type, id)
    end
    replacing(Finance::Accounting::AutomaticPosting, :refresh, poison) do
      assert_equal({processed: 1, failed: 1}, @outbox.drain(@book))
      assert_equal 1, posted(good).count
      marker = markers.sole
      assert_equal [bad.id, 1, "Finance::Accounting::Poster::Unbalanced"], [marker.source_id, marker.attempts, marker.last_error]
      first_wait = marker.retry_at - Time.current
      assert_equal({processed: 0, failed: 0}, @outbox.drain(@book), "not retried before its time")
      travel_to(marker.retry_at + 1.second) do
        assert_equal({processed: 0, failed: 1}, @outbox.drain(@book))
        assert_equal 2, marker.reload.attempts
        assert_operator marker.retry_at - Time.current, :>, first_wait
      end
    end
    failing = @outbox.status[:failing]
    assert_equal [{book_id: @book.id, source_type: "Finance::Transaction", error: "Finance::Accounting::Poster::Unbalanced", markers: 1}], failing
    travel_to(markers.sole.retry_at + 1.second) { @outbox.drain(@book) }
    assert_equal 1, posted(bad).count
    assert_consistent
  end

  test "a rolled-back write leaves no marker and enqueues nothing" do
    enqueued = 0
    replacing(Finance::AccountingPostJob.singleton_class, :perform_later, ->(*) { enqueued += 1 }) do
      Finance::Transaction.transaction do
        expense
        Finance::Transaction.where(user_id: @user.id).update_all(amount: -1)
        raise ActiveRecord::Rollback
      end
      assert_equal 0, enqueued
      assert_empty markers
      Finance::Transaction.transaction do
        expense
        expense(-5)
      end
      assert_equal 1, enqueued, "one drain per book and transaction, however many markers"
    end
  end

  test "the sweep drops markers of a book that is no longer a Business book; switching back reconciles everything" do
    entry = nil
    without_delivery { entry = expense }
    @book.update!(book_type: "personal")
    without_delivery { expense(-7) }
    assert_equal 1, markers.count, "a Personal book receives no markers"
    assert_equal 1, @outbox.sweep[:dropped]
    assert_equal 0, entries.count
    @book.update!(book_type: "business")
    assert_equal 2, entries.posted.count
    assert_equal 1, posted(entry).count
    assert_empty markers
  end

  test "an interrupted whole-book reconciliation is taken up again" do
    @book.update!(book_type: "personal")
    3.times { |index| expense(-10 - index, booked_on: DAY + index) }
    calls = 0
    original = Finance::Accounting::AutomaticPosting.instance_method(:refresh)
    dying = lambda do |type, id|
      calls += 1
      raise Killed if calls == 2
      original.bind_call(self, type, id)
    end
    replacing(Finance::Accounting::AutomaticPosting, :refresh, dying) { assert_raises(Killed) { @book.update!(book_type: "business") } }
    assert_equal ["Finance::Book"], markers.pluck(:source_type)
    @outbox.sweep
    assert_equal 3, entries.posted.where(source_type: "Finance::Transaction").count
    assert_empty markers
    assert_consistent
  end

  test "one source that cannot be reconciled does not stop the rest of the book" do
    @book.update!(book_type: "personal")
    bad = expense(-10)
    good = expense(-20, booked_on: DAY + 1)
    original = Finance::Accounting::Poster.instance_method(:post_transaction)
    poison = lambda do |t|
      raise Finance::Accounting::Poster::Unbalanced if t.id == bad.id
      original.bind_call(self, t)
    end
    replacing(Finance::Accounting::Poster, :post_transaction, poison) { @book.update!(book_type: "business") }
    assert_equal 1, posted(good).count
    assert_equal [["Finance::Transaction", bad.id, 1]], markers.pluck(:source_type, :source_id, :attempts)
  end

  test "the audit finds and repairs a write that left no marker, and skips a book whose data did not change" do
    entry = expense
    other = expense(-12)
    connection = ActiveRecord::Base.connection
    connection.execute("UPDATE finance_transactions SET amount = -99 WHERE id = #{entry.id}")
    connection.execute("DELETE FROM finance_transactions WHERE id = #{other.id}")
    assert_empty markers, "SQL sent past Active Record is not seen by the outbox"
    assert_equal [["Finance::Transaction", entry.id], ["Finance::Transaction", other.id]], Finance::Accounting::Consistency.drift(@book)
    assert_equal 2, entries.posted.count, "drift only reports"

    result = @outbox.sweep(audit: 5)
    assert_equal [1, 2], [result[:audited], result[:drift]]
    assert_equal [BigDecimal(-99), BigDecimal(99)], posted(entry).sole.lines.pluck(:functional_amount).sort
    assert_equal 0, posted(other).count
    state = Finance::JournalState.find_by!(book_id: @book.id)
    assert_equal [1, 2, 2], [state.audits, state.drift_found, state.last_drift["count"]]
    assert_equal [["Finance::Transaction", entry.id], ["Finance::Transaction", other.id]], state.last_drift["sources"]
    assert_consistent

    # The repair wrote journal rows, which moves the owner's revision once; after that an unchanged revision
    # (Task 01's change signal) proves there is nothing to audit.
    @outbox.sweep(audit: 5)
    audits = state.reload.audits
    reads = 0
    counter = ->(*, payload) { reads += 1 if payload[:sql].include?("finance_transactions") }
    ActiveSupport::Notifications.subscribed(counter, "sql.active_record") { assert_equal 0, @outbox.sweep(audit: 5)[:audited] }
    assert_equal audits, state.reload.audits
    assert_equal 0, reads, "a skipped book's ledger is not read"

    connection.execute("UPDATE finance_transactions SET amount = -98 WHERE id = #{entry.id}")
    assert_equal [1, 1], @outbox.sweep(audit: 5).values_at(:audited, :drift), "any write moves the revision, whatever its path"
    assert_consistent
  end

  test "a category that moves to another root is repaired by reconciliation" do
    entry = expense
    tree = Finance::CategoryTree.new(@user)
    shopping = Finance::Category.where(user_id: @user.id).find_by!(name: "Shopping")
    assert_nil shopping.parent_id
    child = Finance::Category.create!(user_id: @user.id, name: "Stationery", parent_id: shopping.id, category_kind: "expense")
    entry.update!(category: "Stationery")
    account = -> { posted(entry).sole.lines.joins(:ledger_account).where.not(finance_ledger_accounts: {account_class: "asset"}).sole.ledger_account.system_key }
    assert_equal "category:#{shopping.id}", account.call
    other_root = tree.roots("expense").find { |node| node.id != shopping.id }
    ActiveRecord::Base.connection.execute("UPDATE finance_categories SET parent_id = #{other_root.id} WHERE id = #{child.id}")
    assert_equal [["Finance::Transaction", entry.id]], Finance::Accounting::Consistency.drift(@book)
    Finance::Accounting::Consistency.audit(@book)
    assert_equal "category:#{other_root.id}", account.call
    assert_consistent
  end

  test "changing the book currency reverses the original amounts in their currency and reposts in the new one" do
    sheet = Finance::Fx::Snapshot.new(base: "EUR", rates: {"EUR" => "1", "USD" => "1.2"}, provider: "Fixture",
      effective_on: DAY, fetched_at: DAY.to_time.utc.iso8601)
    Finance::Fx::Store.new.save(sheet, synchronized_at: DAY.to_time.utc)
    bank = @user.finance_bank_accounts.create!(name: "Euro", manual: true, account_type: "checking", currency: "EUR")
    source = expense(-10, bank_account: bank, source_currency: "EUR")
    original = posted(source).sole
    assert_equal "USD", original.functional_currency
    assert_equal [-12, 12], original.lines.order(:functional_amount).pluck(:functional_amount)

    Finance::Fx::Preferences.new(@user).update!(base_currency: "EUR")

    assert_equal "reversed", original.reload.status
    reversal = entries.find_by!(reverses_entry: original)
    assert_equal "USD", reversal.functional_currency
    original_lines = original.lines.order(:ledger_account_id)
    expected = original_lines.map { |line| [line.ledger_account_id, line.native_currency, -line.native_amount, -line.functional_amount] }
    assert_equal expected, reversal.lines.order(:ledger_account_id).pluck(:ledger_account_id, :native_currency, :native_amount, :functional_amount)
    replacement = posted(source).sole
    assert_equal "EUR", replacement.functional_currency
    assert_equal [-10, 10], replacement.lines.order(:functional_amount).pluck(:functional_amount)
    assert_empty markers
    @book.reload
    assert_consistent
  end

  test "legacy job payloads are turned into markers and posted" do
    entry = nil
    without_delivery { entry = expense }
    markers.delete_all
    Finance::AccountingPostJob.perform_now(@book.id, [["Finance::Transaction", entry.id]])
    assert_equal 1, posted(entry).count
    statement = Finance::Statement.create!(user: @user, filename: "s.csv", currency: "USD", sha256: "a" * 64, transaction_count: 1, bank_account: @bank)
    row = nil
    without_delivery { row = expense(-4, statement: statement, entry_origin: "import") }
    markers.delete_all
    Finance::StatementPostJob.perform_now(@book.id, statement.id)
    assert_equal 1, posted(row).count
    assert_empty markers
  end
end
