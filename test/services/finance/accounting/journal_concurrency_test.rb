require "test_helper"

# Real concurrency on separate connections (no transactional fixture): writers of one Business book change the
# ledger through services and callback-free writes while every commit drains the outbox inline and extra threads
# drain and sweep at the same time. Afterwards the journal must be what a rebuild gives, with one live effect per
# source and no marker left; nobody may have deadlocked or failed.
class FinanceJournalConcurrencyTest < ActiveSupport::TestCase
  self.use_transactional_tests = false
  TODAY = Date.new(2026, 11, 30)
  C = Finance::Accounting::Consistency

  setup do
    ActiveRecord::Base.connection.disable_query_cache!
    @user = create(:onboarded_user, email: "journal-cc-#{SecureRandom.hex(6)}@example.com", usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    @book = Finance::Book.default_for(@user)
    @book.update!(book_type: "business", base_currency: "USD")
    @accounts = Array.new(2) { |index| @user.finance_bank_accounts.create!(name: "CC #{index}", manual: true, account_type: "checking", currency: "USD") }
    ledger = Finance::Ledger.new(@user)
    ledger.tree
    ledger.bulk do
      24.times { |index| ledger.create(kind: "expense", amount: format("%d.%02d", 5 + index, index), booked_on: (TODAY - index).iso8601, account_id: @accounts[index % 2].id, category: "Shopping", description: "CC seed #{index}") }
    end
  end

  teardown do
    next unless @user
    team_ids = Membership.where(user_id: @user.id).pluck(:team_id)
    Finance::JournalDirtySource.where(book_id: @book.id).delete_all
    Finance::DataDeletion.call(user: @user)
    User.find_by(id: @user.id)&.destroy!
    Team.where(id: team_ids).find_each { |team| team.destroy! unless Membership.exists?(team_id: team.id) }
  end

  def threads(count, &block)
    Array.new(count) do |index|
      Thread.new do
        Thread.current.report_on_exception = false
        ActiveRecord::Base.connection_pool.with_connection { block.call(index) }
      end
    end
  end

  def write(thread, round)
    scope = Finance::Transaction.where(user_id: @user.id)
    ledger = Finance::Ledger.new(User.find(@user.id))
    case (thread + round) % 6
    when 0 then ledger.create(kind: "expense", amount: format("%d.%02d", 1 + thread, round), booked_on: (TODAY - round).iso8601, account_id: @accounts[thread % 2].id, category: "Shopping", description: "CC w#{thread}.#{round}")
    when 1 then (record = scope.where(deleted_at: nil).order(:id).offset(thread + round).first) && ledger.update(record, amount: format("%d.%02d", 50 + thread, round))
    when 2 then scope.where(id: scope.order(:id).offset((thread * 7 + round) % 20).limit(3).select(:id)).update_all("amount = amount - 0.01")
    when 3 then (record = scope.where(deleted_at: nil).order(:id).offset((round * 3 + thread) % 20).first) && ledger.delete(record)
    when 4 then (record = scope.where.not(deleted_at: nil).order(:id).first) && ledger.restore(record)
    else scope.where(id: scope.order(:id).offset(round % 15).limit(2).select(:id)).update_all(bank_account_id: @accounts[(thread + round) % 2].id)
    end
  rescue Finance::Ledger::Invalid, ActiveRecord::RecordNotFound
    nil # a refused write changes nothing
  end

  test "concurrent writers and drains leave one consistent journal" do
    rounds = 6
    failures = Queue.new
    stop = false
    writers = threads(4) do |thread|
      rounds.times { |round| write(thread, round) }
    rescue => error
      failures << "writer #{thread}: #{error.class}: #{error.message.first(200)}"
    end
    drainers = threads(2) do |thread|
      until stop
        thread.zero? ? Finance::Accounting::Outbox.drain(Finance::Book.find(@book.id)) : Finance::Accounting::Outbox.sweep
        sleep 0.01
      end
    rescue => error
      failures << "drainer #{thread}: #{error.class}: #{error.message.first(200)}"
    end
    begin
      writers.each { |thread| thread.join(240) or flunk("a writer did not finish (deadlock?)") }
    ensure
      stop = true # also when a writer is stuck, so the drainers end and release their connections
    end
    drainers.each { |thread| thread.join(120) or flunk("a drainer did not finish") }
    assert failures.empty?, Array.new(failures.size) { failures.pop }.join("\n")

    Finance::Accounting::Outbox.drain(@book)
    markers = Finance::JournalDirtySource.where(book_id: @book.id)
    assert_equal 0, markers.where(attempts: 0).count, "every marker was processed"
    # A drain that lost three deadlock retries in a row would leave a failing marker; the sweep takes it later.
    travel_to(1.day.from_now) { Finance::Accounting::Outbox.sweep } if markers.exists?
    assert_empty markers.pluck(:source_type, :source_id, :last_error)
    assert_empty C.violations(@book).select { |_, list| list.any? }
    assert_empty C.drift(@book)
    assert_equal C.rebuilt_projection(@book), C.projection(@book)
    assert_operator Finance::JournalEntry.where(book_id: @book.id, entry_type: "reversal").count, :>, 0
  end

  test "a promotion includes a Personal write that is still uncommitted when the book changes" do
    @book.update!(book_type: "personal")
    entry = Finance::Transaction.where(user_id: @user.id).first
    wrote = Queue.new
    release_writer = Queue.new
    promotion_pid = Queue.new
    writer = threads(1) do
      Finance::Transaction.transaction do
        Finance::Transaction.find(entry.id).update_column(:amount, -987)
        wrote << true
        release_writer.pop(timeout: 30) || raise("writer timed out")
      end
    end.sole
    begin
      assert wrote.pop(timeout: 20)
      promoter = threads(1) do
        promotion_pid << Finance::Book.connection.select_value("SELECT pg_backend_pid()")
        Finance::Book.find(@book.id).update!(book_type: "business")
      end.sole
      pid = Integer(promotion_pid.pop(timeout: 10))
      # Wait until promotion either waits for the writer or finishes its reconciliation.
      # With the old implementation it finishes and the later commit leaves stale lines.
      Timeout.timeout(15) do
        while promoter.alive? && Finance::Book.connection.select_value("SELECT wait_event_type FROM pg_stat_activity WHERE pid = #{pid}") != "Lock"
          sleep 0.01
        end
      end
    ensure
      release_writer << true
      assert writer.join(30)
      writer.value
      if promoter
        assert promoter.join(30)
        promoter.value
      end
    end
    assert_empty C.drift(@book.reload)
  end

  test "a row entering the update filter after marking is not changed without a marker" do
    first, later = Finance::Transaction.where(user_id: @user.id).order(:id).limit(2)
    predicate = "marking race"
    first.update_column(:note, predicate)
    writer = Thread.current
    interleaved = false
    hook = lambda do |event|
      next unless Thread.current == writer && !interleaved && event.payload[:name] == "Journal Outbox Mark"
      interleaved = true
      thread = threads(1) { Finance::Transaction.find(later.id).update_column(:note, predicate) }.sole
      assert thread.join(10), "concurrent write did not finish"
      thread.value
    end
    count = ActiveSupport::Notifications.subscribed(hook, "sql.active_record") do
      Finance::Transaction.where(user_id: @user.id, note: predicate).update_all(amount: -123)
    end
    assert interleaved
    assert_equal 1, count
    assert_equal(-123, first.reload.amount)
    assert_not_equal(-123, later.reload.amount)
    assert_empty C.drift(@book)
  end

  test "a marker committed while its source is being posted is never lost" do
    entry = Finance::Transaction.where(user_id: @user.id).order(:id).first
    Finance::Accounting::Outbox.drain(@book)
    inside = Queue.new
    proceed = Queue.new
    original = Finance::Accounting::AutomaticPosting.instance_method(:refresh)
    first = true
    Finance::Accounting::AutomaticPosting.define_method(:refresh) do |type, id|
      result = original.bind_call(self, type, id)
      if first
        first = false
        inside << true # the old amount is posted; the marker is not removed yet
        proceed.pop(timeout: 60) # bounded: a failed assertion in the main thread must not leave this thread waiting
      end
      result
    end
    job = Finance::AccountingPostJob.method(:perform_later).unbind
    Finance::AccountingPostJob.singleton_class.define_method(:perform_later) { |*| nil }
    begin
      Finance::Transaction.where(id: entry.id).update_all(amount: -111)
      drainer = threads(1) { Finance::Accounting::Outbox.drain(Finance::Book.find(@book.id)) }.first
      # Bounded waits: if the drainer fails before it signals, the test fails instead of hanging.
      inside.pop(timeout: 60) or flunk("the drain never reached the posting (#{drainer.status.inspect})")
      # Another connection commits a newer change of the same source, with its own marker.
      threads(1) { Finance::Transaction.where(id: entry.id).update_all(amount: -222) }.first.join(60) or flunk("the second writer did not finish")
      proceed << true
      drainer.join(60) or flunk("drain did not finish")
    ensure
      Finance::AccountingPostJob.singleton_class.define_method(:perform_later, job)
      Finance::Accounting::AutomaticPosting.define_method(:refresh, original)
    end
    posted = Finance::JournalEntry.posted.where(book_id: @book.id, source_type: "Finance::Transaction", source_id: entry.id).where.not(entry_type: "reversal").sole
    assert_equal [BigDecimal(-222), BigDecimal(222)], posted.lines.pluck(:functional_amount).sort
    assert_empty Finance::JournalDirtySource.where(book_id: @book.id)
  end
end
