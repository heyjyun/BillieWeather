require "test_helper"
require_relative "support/engine_helpers"

# Real threads, each with its own connection, against COMMITTED data (so the class is non-transactional and every test
# removes what it created with Scenarios.cleanup). Properties of the materialization engine (see the headers of
# materialization.rb and refresher.rb):
#   * a refresher running beside writers never leaves facts that differ from the ledger once writers stop;
#   * a reader in mode "on" never returns a value that differs from the live value when the live value was stable
#     around the read (it never serves stale facts), and never raises;
#   * simultaneous refreshers return only built / refreshed / current / busy, leave one state row and the same facts;
#   * a refresh that fails inside its transaction rolls back completely (log rows stay, facts unchanged) and the next one
#     succeeds;
#   * a writer transaction that rolls back leaves no log row and no fact change;
#   * applying changes again, replayed or after a forced rebuild, yields identical facts (idempotency).
# The pool is 5 connections: at most four worker threads plus the test's own connection.
module BillieConsistency
  class EngineConcurrencyTest < ActiveSupport::TestCase
    include EngineHelpers
    self.use_transactional_tests = false
    S = BillieConsistency::Scenarios
    ALLOWED = %i[built refreshed current busy].freeze

    setup do
      # The test connection has Rails' query cache on, which would serve identical statements from memory across other
      # connections' commits (normal per-request behaviour, see the report); these tests read the database itself.
      ActiveRecord::Base.connection.disable_query_cache!
      @sheets_before = Finance::Fx::Store::Sheet.pluck(:id)
      @today = Date.new(2026, 12, 8)
      @user = S.send(:new_user)
      @accounts = Array.new(3) { |i| S.send(:manual_account, @user, name: "CC #{i}", currency: "USD", opening: 100 * i) }
      ledger = Finance::Ledger.new(@user)
      ledger.bulk do
        36.times { |i| ledger.create(kind: (i % 5 == 0) ? "income" : "expense", amount: format("%d.%02d", 5 + i, i), booked_on: (@today - 11 * i).iso8601, account_id: @accounts[i % 3].id, description: "CC seed #{i}") }
      end
      @profile = Finance::Profile.find_by!(user_id: @user.id)
    end

    teardown do
      S.cleanup(@user) if @user
      Finance::Fx::Store::Sheet.where.not(id: @sheets_before).delete_all
    end

    def threads(count, &block)
      Array.new(count) do |index|
        Thread.new do
          Thread.current.report_on_exception = false
          ActiveRecord::Base.connection_pool.with_connection { block.call(index) }
        end
      end
    end

    # One write by thread `t` on round `r`: a mix of real ledger writes and raw bypasses.
    def write(t, r, user_id)
      ledger = Finance::Ledger.new(User.find(user_id))
      account = @accounts[(t + r) % @accounts.size]
      case (t + r) % 6
      when 0 then ledger.create(kind: "expense", amount: format("%d.%02d", 1 + t, r), booked_on: (@today - r * 9).iso8601, account_id: account.id, description: "CC w#{t}.#{r}")
      when 1
        record = Finance::Transaction.where(user_id: user_id, entry_origin: "manual").order(:id).offset(t + r).first
        return false unless record # nothing at that offset: no write
        ledger.update(record, amount: format("%d.%02d", 50 + t, r))
      when 2 then Finance::Transaction.where(user_id: user_id).order(:id).offset((t * 7 + r) % 30).limit(3).update_all("amount = amount - 0.01")
      when 3 then Finance::Transaction.where(user_id: user_id).order(:id).offset(r % 20).limit(2).update_all("booked_on = booked_on - 31")
      when 4 then ledger.adjust_balance(Finance::BankAccount.find(account.id), 1000 + t * 13 + r, on: @today - r)
      else Finance::Transaction.where(user_id: user_id, deleted_at: nil).order(:id).offset((r * 3 + t) % 25).limit(1).update_all(deleted_at: Time.current)
      end
      true
    rescue Finance::Ledger::Invalid, ActiveRecord::RecordNotFound
      false # a refused write changes nothing
    end

    def mode_on_groups
      M.with_mode("on") { Finance::AccountFacts.new(user: User.find(@user.id), today: @today, profile_currency: @profile.currency).groups }
    end

    def mode_off_groups
      M.with_mode("off") { Finance::AccountFacts.new(user: User.find(@user.id), today: @today, profile_currency: @profile.currency).groups }
    end

    def plain(groups) = groups.values.flatten.map(&:to_h).sort_by { |h| [h[:account_id], h[:currency].to_s] }

    # ------------------------------------------------------------------------------------------------------------------

    test "writers against a looping refresher: facts equal the ledger at every quiet point and at the end" do
      M.refresh(@user.id)
      results = Queue.new
      stop = false
      refresher = threads(1) { |_| until stop do results << M.refresh(@user.id); end }.first
      4.times do |round|
        threads(3) { |t| 8.times { |r| write(t, round * 8 + r, @user.id) } }.each(&:join)
        # Writers are quiet (the refresher still runs): a read in mode "on" must equal a live read taken right now.
        assert_equal plain(mode_off_groups), plain(mode_on_groups), "round #{round}: mode on != live while the refresher runs"
      end
      stop = true
      refresher.join
      outcomes = []
      outcomes << results.pop until results.empty?
      assert_operator outcomes.size, :>, 0
      assert_empty outcomes - ALLOWED, "refresh returned #{outcomes.uniq}"
      M.refresh(@user.id)
      assert_engine_equals_live(@user, @today, "after writers and refresher")
      assert_verify_ok(@user, "after writers and refresher")
      assert_equal 1, M::State.where(user_id: @user.id).count
    end

    test "a reader in mode on never differs from a stable live value and never raises" do
      M.refresh(@user.id)
      stop = false
      checked = Queue.new
      reads = Queue.new
      problems = Queue.new
      reader = threads(1) do |_|
        until stop
          begin
            before = plain(mode_off_groups)
            served = plain(mode_on_groups)
            after = plain(mode_off_groups)
            clean_log = change_log_count(@user.id).zero?
            reads << true
            checked << clean_log if before == after
            problems << [:stale, before: before, served: served] if before == after && served != before
          rescue => error
            problems << [:raised, error.class.name, error.message.first(200)]
          end
        end
      end.first
      written = Queue.new
      writers = threads(2) { |t| 14.times { |r| written << write(t + 1, r, @user.id); sleep 0.03 } }
      writers.each(&:join)
      outcomes = []
      outcomes << written.pop until written.empty?
      # The test is only meaningful if the writers really wrote (a renamed Ledger method must not turn them into no-ops).
      assert_operator outcomes.count(true), :>=, outcomes.size / 2, "most concurrent writes succeeded"
      sleep 0.3 # the reader keeps reading the quiet ledger
      stop = true
      reader.join
      issues = []
      issues << problems.pop until problems.empty?
      assert_empty issues, "reader problems: #{issues.first(2).inspect}"
      windows = []
      windows << checked.pop until checked.empty?
      assert_operator reads.size, :>=, 5, "the reader read many times"
      assert_operator windows.size, :>, 0, "at least one stable window was checked"
      assert_equal plain(mode_off_groups), plain(mode_on_groups)
      assert_verify_ok(@user, "after the reader run")
    end

    test "many simultaneous refreshers: allowed results only, one state row, identical facts" do
      # Never built: the first of them builds, the others get :built/:busy/:current.
      assert_equal 0, M::State.where(user_id: @user.id).count
      start = Queue.new
      collect = ->(count) {
        ts = threads(count) { |_| start.pop; M.refresh(@user.id) }
        count.times { start << true }
        ts.map(&:value)
      }
      first = collect.call(4)
      assert_empty first - ALLOWED
      assert_includes first, :built
      assert_equal 1, first.count(:built), "exactly one thread built"
      assert_equal 1, M::State.where(user_id: @user.id).count

      threads(3) { |t| 6.times { |r| write(t, r, @user.id) } }.each(&:join)
      second = collect.call(4)
      assert_empty second - ALLOWED
      M.refresh(@user.id)
      assert M.fresh?(@user.id)
      assert_equal 1, M::State.where(user_id: @user.id).count, "exactly one state row"
      assert_engine_equals_live(@user, @today, "after simultaneous refreshers")
      assert_verify_ok(@user, "after simultaneous refreshers")
      tables = fact_tables(@user.id)
      M.refresh(@user.id, force: true)
      assert_equal tables, fact_tables(@user.id), "a rebuild reproduces the facts the incremental refreshes left"
    end

    # Replaces a private Refresher method by one that raises on its first call inside the refresh transaction.
    def with_fault(method)
      klass = Finance::Materialization::Refresher
      original = "__orig_#{method}"
      calls = 0
      klass.class_eval do
        alias_method original, method
        define_method(method) do |*args, **kwargs, &block|
          calls += 1
          raise "injected fault in #{method}" if calls == 1
          send(original, *args, **kwargs, &block)
        end
        private method
      end
      yield
    ensure
      klass.class_eval do
        alias_method method, original
        remove_method original
        private method
      end
    end

    test "a refresh that fails after consuming the log rolls back completely; the next refresh succeeds" do
      M.refresh(@user.id)
      Finance::Transaction.where(user_id: @user.id).order(:id).limit(4).update_all("amount = amount + 2.5")
      Finance::Transaction.where(user_id: @user.id).order(:id).offset(10).limit(2).update_all("booked_on = booked_on - 40")
      log_before = change_log_count(@user.id)
      assert_operator log_before, :>, 0
      tables = fact_tables(@user.id)
      state = M::State.find_by(user_id: @user.id).attributes
      with_fault(:recompute) do
        assert_raises(RuntimeError) { M.refresh(@user.id) }
      end
      assert_equal log_before, change_log_count(@user.id), "the DELETE of the log rows was rolled back"
      assert_equal tables, fact_tables(@user.id), "facts unchanged"
      assert_equal state, M::State.find_by(user_id: @user.id).attributes, "state unchanged"
      refute M.fresh?(@user.id), "still stale, so readers keep computing live"
      assert_equal plain(mode_off_groups), plain(mode_on_groups), "a reader meanwhile is still right"
      assert_includes %i[refreshed current], M.refresh(@user.id), "(the reader above may already have applied the waiting changes)"
      assert_engine_equals_live(@user, @today, "after the retried refresh")
      assert_verify_ok(@user, "after the retried refresh")
    end

    test "a build that fails half way rolls back; the previous facts survive and a retry rebuilds" do
      M.refresh(@user.id)
      tables = fact_tables(@user.id)
      Finance::Transaction.where(user_id: @user.id).order(:id).limit(3).update_all("amount = amount + 1")
      log_before = change_log_count(@user.id)
      with_fault(:insert) do
        assert_raises(RuntimeError) { M.refresh(@user.id, force: true) }
      end
      assert_equal tables, fact_tables(@user.id), "the DELETE of the old facts was rolled back too"
      assert_equal log_before, change_log_count(@user.id)
      assert_equal :built, M.refresh(@user.id, force: true)
      assert_engine_equals_live(@user, @today, "after the rebuild")
      assert_verify_ok(@user, "after the rebuild")
    end

    test "a writer transaction that rolls back leaves no log row and no fact change" do
      M.refresh(@user.id)
      assert_equal 0, change_log_count(@user.id)
      tables = fact_tables(@user.id)
      ActiveRecord::Base.transaction do
        Finance::Ledger.new(@user).create(kind: "expense", amount: "12.34", booked_on: @today.iso8601, account_id: @accounts[0].id, description: "CC rolled back")
        Finance::Transaction.where(user_id: @user.id).update_all("amount = amount + 1")
        assert_operator change_log_count(@user.id), :>, 0, "inside the transaction the writer's own log rows exist"
        raise ActiveRecord::Rollback
      end
      assert_equal 0, change_log_count(@user.id), "no log row survives the rollback"
      assert M.fresh?(@user.id), "nothing to apply"
      assert_equal :current, M.refresh(@user.id)
      assert_equal tables, fact_tables(@user.id)
      assert_engine_equals_live(@user, @today, "after a rolled back writer")
      # The same from another connection, concurrently with a refresher.
      threads(1) do |_|
        ActiveRecord::Base.transaction do
          Finance::Transaction.where(user_id: @user.id).limit(5).update_all("amount = amount * 2")
          M.refresh(@user.id) # cannot see the uncommitted log rows of the other connection's writer
          raise ActiveRecord::Rollback
        end
      end.each(&:join)
      assert_equal 0, change_log_count(@user.id)
      assert_equal tables, fact_tables(@user.id)
    end

    test "applying again is idempotent: repeated refreshes, replayed log rows in any order, forced rebuilds" do
      M.refresh(@user.id)
      threads(2) { |t| 8.times { |r| write(t, r, @user.id) } }.each(&:join)
      conn = Finance::Transaction.connection
      replay = conn.select_rows("SELECT domain, effect, account_key, period FROM finance_change_log WHERE user_id = #{@user.id} ORDER BY id")
      assert_operator replay.size, :>, 0
      M.refresh(@user.id)
      baseline = fact_tables(@user.id)
      assert_equal :current, M.refresh(@user.id)
      assert_equal baseline, fact_tables(@user.id)

      insert = ->(rows) {
        rows.each { |d, e, k, p| conn.execute("INSERT INTO finance_change_log (user_id, domain, effect, account_key, period) VALUES (#{@user.id}, #{conn.quote(d)}, #{conn.quote(e)}, #{k.nil? ? "NULL" : k.to_i}, #{p.nil? ? "NULL" : conn.quote(p)})") }
      }
      insert.call(replay)
      assert_equal :refreshed, M.refresh(@user.id)
      assert_equal baseline, fact_tables(@user.id), "the same changes applied a second time"
      insert.call(replay.reverse)
      M.refresh(@user.id)
      assert_equal baseline, fact_tables(@user.id), "in reverse order"
      insert.call(replay.shuffle(random: Random.new(7)))
      M.refresh(@user.id)
      assert_equal baseline, fact_tables(@user.id), "in another order"
      2.times do
        assert_equal :built, M.refresh(@user.id, force: true)
        assert_equal baseline, fact_tables(@user.id), "after a forced rebuild"
      end
      insert.call(replay)
      M.refresh(@user.id)
      assert_equal baseline, fact_tables(@user.id), "replayed after a rebuild"
      assert_engine_equals_live(@user, @today, "after replays")
      assert_verify_ok(@user, "after replays")
    end
  end
end
