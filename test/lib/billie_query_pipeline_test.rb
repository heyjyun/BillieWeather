require "test_helper"

# BillieQueryPipeline sends independent SELECTs in one round trip and fills Active Record's query cache.
# These tests pin the Active Record internals it relies on: if an upgrade changes the cache key, the binds
# or the result casting, the "served from the cache" assertions fail.
class BillieQueryPipelineTest < ActiveSupport::TestCase
  setup do
    BillieQueryPipeline.reset!
    @user = create(:user)
    @other = create(:user)
    Finance::Profile.find_or_create_by!(user: @user)
    now = Time.current
    @account = Finance::BankAccount.create!(user: @user, manual: true, name: "Wallet", account_type: "cash", currency: "USD", opening_balance: BigDecimal("12.34"),
      opening_balance_on: Date.new(2026, 5, 1), balance_snapshot: true)
    Finance::BankAccount.create!(user: @other, manual: true, name: "Theirs", account_type: "cash", currency: "USD", opening_balance: 99)
    Finance::Transaction.insert_all!(3.times.map { |n|
      {user_id: @user.id, bank_account_id: @account.id, booked_on: Date.new(2026, 6, 1) + n, description: "e#{n}", original_description: "e#{n}", amount: BigDecimal("1.05") * (n + 1),
       kind: "expense", category: "Groceries", entry_origin: "manual", user_locked_fields: ["kind"], created_at: now, updated_at: now}
    })
  end

  # [[name, sql, cached]] of everything Active Record reports while the block runs.
  def statements
    seen = []
    subscriber = ActiveSupport::Notifications.subscribe("sql.active_record") do |event|
      seen << [event.payload[:name], event.payload[:sql], !!event.payload[:cached]] unless event.payload[:name] == "SCHEMA"
    end
    yield
    seen
  ensure
    ActiveSupport::Notifications.unsubscribe(subscriber)
  end

  def cached(&block) = ActiveRecord::Base.cache(&block)

  test "warmed relations are then answered by the query cache with the same records" do
    accounts = -> { @user.finance_bank_accounts.ordered }
    entries = -> { @user.finance_transactions.live.where(booked_on: Date.new(2026, 6, 1)..).order(:booked_on) }
    raw = "SELECT COUNT(*) AS n, SUM(amount) AS total FROM finance_transactions WHERE user_id = #{Integer(@user.id)}"
    # Read without the query cache (tests run with it on), so the batch below has all three to fetch.
    expected_accounts, expected_entries = ActiveRecord::Base.uncached { [accounts.call.to_a, entries.call.to_a] }
    cached do
      sent = nil
      warming = statements { sent = BillieQueryPipeline.warm(accounts.call, entries.call, BillieQueryPipeline.sql(raw, "Totals")) }
      assert_equal 3, sent
      assert_equal [["Pipeline", false]], warming.map { |name, _, hit| [name, hit] }, "one round trip"
      reading = statements do
        assert_equal expected_accounts, accounts.call.to_a
        loaded = entries.call.to_a
        assert_equal expected_entries, loaded
        assert_equal expected_entries.map(&:attributes), loaded.map(&:attributes)
        # Types survive: decimals, dates, jsonb, and a find_by through the statement cache.
        assert_equal [BigDecimal("1.05"), Date.new(2026, 6, 1), ["kind"]], [loaded.first.amount, loaded.first.booked_on, loaded.first.user_locked_fields]
        assert_kind_of BigDecimal, loaded.first.amount
        row = ActiveRecord::Base.lease_connection.select_all(raw, "Totals").first
        assert_equal [3, BigDecimal("6.30")], [row["n"], row["total"]]
      end
      assert reading.any?, "the reads are reported"
      assert reading.all? { |_, _, hit| hit }, "every read came from the cache: #{reading.reject { |_, _, hit| hit }.map(&:first)}"
    end
  end

  test "find_by and association loads hit a warmed relation with the same SQL and binds" do
    cached do
      BillieQueryPipeline.warm(Finance::Profile.where(user: @user).limit(1), @user.finance_bank_accounts.ordered)
      reading = statements do
        assert_equal @user.id, Finance::Profile.find_by(user: @user).user_id
        assert_equal [@account.id], @user.finance_bank_accounts.ordered.map(&:id)
      end
      assert_equal [true, true], reading.map(&:last), reading.inspect
    end
  end

  # pluck reads the column types from the result itself for expressions the model has no attribute for.
  test "a warmed pluck keeps the result's own column types" do
    dates = -> { @user.finance_transactions.select("MAX(booked_on)", "SUM(amount)", "COUNT(*)", "jsonb_agg(DISTINCT kind)") }
    cached do
      assert_equal 2, BillieQueryPipeline.warm(dates.call, @user.finance_bank_accounts.ordered)
      reading = statements do
        assert_equal [[Date.new(2026, 6, 3), BigDecimal("6.30"), 3, ["expense"]]],
          @user.finance_transactions.pluck(Arel.sql("MAX(booked_on)"), Arel.sql("SUM(amount)"), Arel.sql("COUNT(*)"), Arel.sql("jsonb_agg(DISTINCT kind)"))
      end
      assert_equal [true], reading.map(&:last), reading.inspect
    end
  end

  test "a write after warming clears the cache, so the next read sees the new data" do
    relation = -> { @user.finance_bank_accounts.ordered }
    cached do
      BillieQueryPipeline.warm(relation.call, Finance::Profile.where(user: @user).limit(1))
      @account.update!(custom_name: "Renamed")
      reading = statements { assert_equal ["Renamed"], relation.call.map(&:custom_name) }
      assert_equal [false], reading.map(&:last), "the read went to the database again"
    end
  end

  test "results are per owner: warming one person's queries never answers another's" do
    cached do
      BillieQueryPipeline.warm(@user.finance_bank_accounts.ordered, Finance::Profile.where(user: @user).limit(1))
      reading = statements { assert_equal ["Theirs"], @other.finance_bank_accounts.ordered.map(&:name) }
      assert_equal [false], reading.map(&:last)
      assert_equal ["Wallet"], @user.finance_bank_accounts.ordered.map(&:name)
    end
  end

  test "already cached queries are not sent again, and one query alone is not worth a batch" do
    cached do
      @user.finance_bank_accounts.ordered.to_a
      assert_equal 0, BillieQueryPipeline.warm(@user.finance_bank_accounts.ordered, Finance::Profile.where(user: @user).limit(1))
      assert_equal 2, BillieQueryPipeline.warm(@user.finance_bank_accounts.ordered, Finance::Profile.where(user: @user).limit(1), Finance::Statement.where(user_id: @user.id))
      assert_equal 0, BillieQueryPipeline.warm(@user.finance_bank_accounts.ordered, Finance::Profile.where(user: @user).limit(1), Finance::Statement.where(user_id: @user.id))
    end
  end

  test "nothing is sent without a query cache, when switched off, or for queries that are not plain reads" do
    relations = -> { [@user.finance_bank_accounts.ordered, Finance::Statement.where(user_id: @user.id)] }
    ActiveRecord::Base.uncached { assert_equal 0, BillieQueryPipeline.warm(*relations.call) }
    cached do
      previous = ENV["BILLIE_QUERY_PIPELINE"]
      ENV["BILLIE_QUERY_PIPELINE"] = "0"
      assert_equal 0, BillieQueryPipeline.warm(*relations.call)
      ENV["BILLIE_QUERY_PIPELINE"] = previous
      # A locking read, an empty relation, an eager-loading relation and a write are refused one by one.
      refused = [@user.finance_bank_accounts.lock, Finance::BankAccount.none, @user.finance_transactions.eager_load(:bank_account),
        BillieQueryPipeline.sql("UPDATE finance_bank_accounts SET note = 'x' WHERE user_id = #{Integer(@user.id)}"),
        BillieQueryPipeline.sql("SELECT 1; DELETE FROM finance_bank_accounts"),
        # Active Record's write_query? takes a data-modifying CTE for a read.
        BillieQueryPipeline.sql("WITH gone AS (DELETE FROM finance_bank_accounts WHERE user_id = #{Integer(@user.id)} RETURNING id) SELECT * FROM gone"),
        BillieQueryPipeline.sql("SELECT * FROM (WITH gone AS (DELETE FROM finance_bank_accounts RETURNING id) SELECT * FROM gone) x")]
      connection = ActiveRecord::Base.lease_connection
      refused.each { |query| assert_nil BillieQueryPipeline.send(:entry_for, connection, query), query.inspect.first(120) }
      assert_equal 0, BillieQueryPipeline.warm(*refused)
      assert_nil @account.reload.note
      assert Finance::BankAccount.exists?(@account.id)
      assert_raises(ArgumentError) { BillieQueryPipeline.send(:entry_for, ActiveRecord::Base.lease_connection, "SELECT 1") }
      ActiveRecord::Base.transaction do
        assert_equal 0, BillieQueryPipeline.warm(*relations.call), "not inside a transaction the caller opened"
      end
      ActiveRecord::Base.transaction(requires_new: true, joinable: false) do
        assert_equal 0, BillieQueryPipeline.warm(*relations.call), "nor inside one that is not joinable"
      end
      assert_equal 2, BillieQueryPipeline.warm(*relations.call)
    end
  end
end

# A failing statement must leave the connection usable and the request on the ordinary path. Outside the
# test transaction, because the failure would abort it (which is why batching stays out of open transactions).
class BillieQueryPipelineFailureTest < ActiveSupport::TestCase
  self.use_transactional_tests = false

  setup { BillieQueryPipeline.reset! }

  teardown do
    BillieQueryPipeline.timeout = nil
    BillieQueryPipeline.reset!
  end

  def sql(text) = BillieQueryPipeline.sql(text)

  test "repeated failures pause batching for the process; pages keep working on ordinary queries" do
    ActiveRecord::Base.cache do
      connection = ActiveRecord::Base.lease_connection
      BillieQueryPipeline::FAILURE_LIMIT.times { |n| assert_equal 0, BillieQueryPipeline.warm(sql("SELECT #{n} AS n"), sql("SELECT 1 / 0 AS boom")) }
      assert BillieQueryPipeline.paused?
      assert_equal 0, BillieQueryPipeline.warm(sql("SELECT 6 AS six"), sql("SELECT 7 AS seven")), "nothing is sent while paused"
      assert_equal 6, connection.select_value("SELECT 6 AS six")
      BillieQueryPipeline.reset!
      assert_equal 2, BillieQueryPipeline.warm(sql("SELECT 8 AS eight"), sql("SELECT 9 AS nine"))
    end
  end

  test "a batch that is not answered in time is abandoned, the connection replaced and batching paused" do
    ActiveRecord::Base.cache do
      connection = ActiveRecord::Base.lease_connection
      BillieQueryPipeline.timeout = 0.2
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      assert_equal 0, BillieQueryPipeline.warm(sql("SELECT 1 AS one"), sql("SELECT pg_sleep(5)"))
      assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, :<, 3
      assert BillieQueryPipeline.paused?
      assert_equal 2, connection.select_value("SELECT 2"), "ordinary queries work on the replaced connection"
      assert_equal PG::PQ_PIPELINE_OFF, connection.raw_connection.pipeline_status
    end
  end

  test "a failing statement is skipped and the connection keeps working" do
    ActiveRecord::Base.cache do
      connection = ActiveRecord::Base.lease_connection
      sent = BillieQueryPipeline.warm(BillieQueryPipeline.sql("SELECT 1 AS one"), BillieQueryPipeline.sql("SELECT 1 / 0 AS boom"), BillieQueryPipeline.sql("SELECT 3 AS three"))
      assert_equal 0, sent
      assert_equal PG::PQ_PIPELINE_OFF, connection.raw_connection.pipeline_status
      assert_equal 2, connection.select_value("SELECT 2")
      assert_equal 1, connection.select_value("SELECT 1 AS one"), "the statement runs normally afterwards"
      assert_equal 2, BillieQueryPipeline.warm(BillieQueryPipeline.sql("SELECT 4 AS four"), BillieQueryPipeline.sql("SELECT 5 AS five"))
      assert_equal 5, connection.select_value("SELECT 5 AS five")
    end
  end
end
