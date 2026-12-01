require "test_helper"
require "billie_postgres_cache_store"

# Runs against the real test database. Counters must be exact across processes and threads, because Rails'
# rate_limit and Ai::Gateway's circuit flag depend on them once Redis is gone.
class BilliePostgresCacheStoreTest < ActiveSupport::TestCase
  self.use_transactional_tests = false

  setup do
    @errors = []
    @store = BilliePostgresCacheStore.new(namespace: "t#{SecureRandom.hex(4)}", error_handler: ->(**e) { @errors << e })
  end

  teardown do
    ActiveRecord::Base.connection.execute("DELETE FROM billie_cache_entries")
  end

  test "reads, writes, versions and deletes values" do
    assert @store.write("a", {"x" => [1, "two"]})
    assert_equal({"x" => [1, "two"]}, @store.read("a"))
    assert @store.write("v", "one", version: 1)
    assert_nil @store.read("v", version: 2)
    assert_equal "one", @store.read("v", version: 1)
    assert @store.delete("a")
    assert_nil @store.read("a")
    assert_equal "computed", @store.fetch("f") { "computed" }
    assert_equal "computed", @store.fetch("f") { flunk "should be cached" }
    assert_equal({"f" => "computed"}, @store.read_multi("f", "missing"))
    assert_empty @errors
  end

  test "expired values are invisible and cleaned up" do
    @store.write("short", "x", expires_in: 0.05)
    sleep 0.1
    assert_nil @store.read("short")
    @store.write("stale", "y", expires_in: 0.01)
    sleep 0.05
    assert_operator @store.cleanup, :>=, 1
    assert_equal 0, ActiveRecord::Base.connection.select_value("SELECT count(*) FROM billie_cache_entries WHERE expires_at <= now()")
  end

  test "unless_exist only wins for one writer until the entry expires" do
    assert @store.write("lock", true, unless_exist: true, expires_in: 0.2)
    refute @store.write("lock", true, unless_exist: true, expires_in: 0.2)
    sleep 0.25
    assert @store.write("lock", true, unless_exist: true, expires_in: 0.2)
  end

  test "increment is a fixed window that restarts after expiry" do
    assert_equal 1, @store.increment("c", 1, expires_in: 0.3)
    assert_equal 2, @store.increment("c", 1, expires_in: 0.3)
    expires = ActiveRecord::Base.connection.select_value("SELECT expires_at FROM billie_cache_entries")
    assert_equal 3, @store.increment("c", 1, expires_in: 10)
    assert_equal expires, ActiveRecord::Base.connection.select_value("SELECT expires_at FROM billie_cache_entries"), "later hits must not extend the window"
    assert_equal 3, @store.read("c", raw: true)
    sleep 0.35
    assert_equal 1, @store.increment("c", 1, expires_in: 0.3)
    assert_equal 0, @store.decrement("c")
  end

  # Separate Ruby processes (not fork, which macOS refuses once native image libraries are loaded), each with
  # its own connections, all hitting one key at once.
  WORKER = <<~RUBY
    require "bundler/setup"
    require "active_record"
    require "active_support/cache"
    require "pg"
    require "json"
    require_relative "lib/billie_postgres_cache_store"
    ActiveRecord::Base.establish_connection(JSON.parse(ENV.fetch("BILLIE_CACHE_TEST_DB")))
    store = BilliePostgresCacheStore.new(namespace: ENV.fetch("BILLIE_CACHE_TEST_NS"))
    $stdin.read # start together
    threads = 4.times.map { Thread.new { Integer(ENV.fetch("BILLIE_CACHE_TEST_HITS")).times.map { store.increment("rl", 1, expires_in: 60) } } }
    puts threads.flat_map(&:value).join(",")
  RUBY

  test "rate_limit-style counting is exact across processes" do
    workers = 6
    hits = 25
    db = ActiveRecord::Base.connection_db_config.configuration_hash.merge(pool: 5).to_json
    env = {"BILLIE_CACHE_TEST_DB" => db, "BILLIE_CACHE_TEST_NS" => @store.options[:namespace], "BILLIE_CACHE_TEST_HITS" => hits.to_s}
    pipes = Array.new(workers) do
      reader, child_out = IO.pipe
      child_in, writer = IO.pipe
      pid = Process.spawn(env, RbConfig.ruby, "-e", WORKER, in: child_in, out: child_out, chdir: Rails.root.to_s)
      child_out.close
      child_in.close
      [pid, reader, writer]
    end
    pipes.each { |_, _, writer| writer.close } # release every worker at once
    counts = pipes.flat_map do |pid, reader, _|
      output = reader.read
      assert Process.wait2(pid).last.success?
      output.strip.split(",").map(&:to_i)
    end
    total = workers * 4 * hits
    assert_equal (1..total).to_a, counts.sort, "every hit must receive a distinct count"
    assert_equal total, @store.read("rl", raw: true)
  end

  test "threads sharing one pool agree on the count" do
    threads = 10.times.map { Thread.new { 20.times.map { @store.increment("t", 1, expires_in: 60) } } }
    assert_equal (1..200).to_a, threads.flat_map(&:value).sort
  end

  test "a failing statement inside the caller's transaction leaves it usable" do
    ActiveRecord::Base.transaction do
      ActiveRecord::Base.connection.execute("LOCK TABLE billie_cache_entries IN ACCESS SHARE MODE")
      begin
        @store.send(:with_connection) { |c| c.execute("SELECT 1/0") }
      rescue
        nil
      end
      assert_equal 1, ActiveRecord::Base.connection.select_value("SELECT 1")
    end
  end

  test "database errors are reported without keys and fail open" do
    ActiveRecord::Base.connection.execute("ALTER TABLE billie_cache_entries RENAME TO billie_cache_entries_off")
    assert_nil @store.increment("secret-user-key", 1, expires_in: 60)
    refute @store.write("secret-user-key", "v")
    assert_nil @store.read("secret-user-key")
    assert_equal %i[increment write read], @errors.map { |e| e[:method] }
    refute(@errors.any? { |e| e[:error].message.include?("secret-user-key") && e[:method] == :report })
  ensure
    ActiveRecord::Base.connection.execute("ALTER TABLE IF EXISTS billie_cache_entries_off RENAME TO billie_cache_entries")
  end

  test "delete_matched takes globs within the namespace and refuses regexps" do
    @store.write("forecast/1/a", 1)
    @store.write("forecast/1/b", 2)
    @store.write("forecast/2/a", 3)
    @store.delete_matched("forecast/1/*")
    assert_nil @store.read("forecast/1/a")
    assert_equal 3, @store.read("forecast/2/a")
    assert_raises(ArgumentError) { @store.delete_matched(/forecast/) }
  end

  test "deleting a person's data clears only their cached forecasts" do
    mine = ["finance/prophet/v1", 42, "2026-11-08", "a"]
    similar_id = ["finance/prophet/v1", 421, "2026-11-08", "a"]
    @store.write(mine, 1)
    @store.write(similar_id, 2)
    Finance::DataDeletion.clear_cached_forecasts(42, cache: @store)
    assert_nil @store.read(mine)
    assert_equal 2, @store.read(similar_id)
    assert_empty @errors
  end

  test "oversized values are not stored" do
    refute @store.write("big", SecureRandom.random_bytes(2.megabytes), compress: false)
    assert_nil @store.read("big")
  end

  test "clear removes only this namespace" do
    other = BilliePostgresCacheStore.new(namespace: "other#{SecureRandom.hex(2)}")
    other.write("k", 1)
    @store.write("k", 2)
    @store.clear
    assert_nil @store.read("k")
    assert_equal 1, other.read("k")
  end
end
