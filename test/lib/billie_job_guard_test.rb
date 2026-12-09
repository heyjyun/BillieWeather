require "test_helper"
require "tmpdir"
require Rails.root.join("lib/billie_job_guard").to_s

class BillieJobGuardTest < ActiveSupport::TestCase
  NOW = Time.utc(2026, 12, 9, 12, 0, 0)
  KEY = "job-lease-test-key-0123456789abcdef"
  # Same vectors as ops/local-production/tests/test_job_lease.py (the agent's Python writer).
  VECTOR_HMAC = "hmac-sha256:2f487e39f30f21d0c99f5328ed5818becc550b29c430c65b53cbf2211dad43d4"
  VECTOR_SHA = "sha256:6cc4f6bf6f4c7eea698b6d7e79d40dd16bcbfb18cf7352069cd42b0229bba27d"

  teardown { BillieJobGuard.stop_enforcing! }

  # A signed lease like the agent writes it; `valid_for` seconds after NOW, issued `issued_offset` seconds after NOW.
  def signed(epoch: 7, writable: true, valid_for: 60, issued_offset: 0, key: nil, mutate: nil, base: NOW)
    issued = ((base + issued_offset).to_f * 1000).to_i
    valid = ((base + valid_for).to_f * 1000).to_i
    writer = writable ? "local" : "none"
    payload = BillieJobGuard.lease_payload(epoch, writer, writable, valid, issued)
    doc = {"v" => 1, "epoch" => epoch, "writer" => writer, "writable" => writable, "issued_ms" => issued, "valid_until_ms" => valid,
           "sig" => BillieJobGuard.expected_signature(payload, key)}
    mutate&.call(doc)
    doc
  end

  def lease(dir, body, mode: 0o644)
    path = File.join(dir, "lease.json")
    File.write(path, body.is_a?(String) ? body : JSON.generate(body))
    File.chmod(mode, path)
    path
  end

  def env(path, epoch = "7", **extra) = {"BILLIE_JOB_EPOCH" => epoch, "BILLIE_JOB_LEASE_FILE" => path, "BILLIE_DB_PROVIDER" => "local-production"}.merge(extra.transform_keys(&:to_s))

  def refused(message = nil, &block)
    error = assert_raises(BillieJobGuard::Refused, &block)
    assert_match(message, error.message) if message
  end

  test "signature vectors match the agent's Python writer" do
    payload = BillieJobGuard.lease_payload(7, "local", true, 1_765_300_060_000, 1_765_300_000_000)
    assert_equal VECTOR_HMAC, BillieJobGuard.expected_signature(payload, KEY)
    assert_equal VECTOR_SHA, BillieJobGuard.expected_signature(payload, nil)
  end

  test "a job runs only with the current epoch in a valid, unexpired, writable local lease" do
    Dir.mktmpdir do |dir|
      assert_equal 7, BillieJobGuard.check!(env(lease(dir, signed)), now: NOW)
      refused(/epoch/) { BillieJobGuard.check!(env(lease(dir, signed), "6"), now: NOW) }
      refused(/epoch/) { BillieJobGuard.check!(env(lease(dir, signed(epoch: 8))), now: NOW) }
      refused(/not local|closed/) { BillieJobGuard.check!(env(lease(dir, signed(writable: false))), now: NOW) }
      refused(/expired/) { BillieJobGuard.check!(env(lease(dir, signed(valid_for: -1))), now: NOW) }
      refused(/malformed/) { BillieJobGuard.check!(env(lease(dir, signed(mutate: ->(d) { d["valid_until_ms"] = "soon" }))), now: NOW) }
    end
  end

  test "HMAC key present: unkeyed or wrongly keyed files are refused, keyed files are accepted" do
    Dir.mktmpdir do |dir|
      keyed = {"BILLIE_JOB_LEASE_KEY" => KEY}
      assert_equal 7, BillieJobGuard.check!(env(lease(dir, signed(key: KEY)), **keyed), now: NOW)
      refused(/signature/) { BillieJobGuard.check!(env(lease(dir, signed), **keyed), now: NOW) }
      refused(/signature/) { BillieJobGuard.check!(env(lease(dir, signed(key: "x" * 40)), **keyed), now: NOW) }
      refused(/signature/) { BillieJobGuard.check!(env(lease(dir, signed(key: KEY))), now: NOW) }
      keyfile = File.join(dir, "key")
      File.write(keyfile, "#{KEY}\n")
      assert_equal 7, BillieJobGuard.check!(env(lease(dir, signed(key: KEY)), "BILLIE_JOB_LEASE_KEY_FILE" => keyfile), now: NOW)
    end
  end

  test "tampered files are refused" do
    Dir.mktmpdir do |dir|
      {"epoch" => 8, "valid_until_ms" => 99_999_999_999_999, "writable" => false, "writer" => "cloud"}.each do |field, value|
        path = lease(dir, signed(mutate: ->(d) { d[field] = value }))
        refused { BillieJobGuard.check!(env(path, (field == "epoch") ? "8" : "7"), now: NOW) }
      end
    end
  end

  test "bad files and missing variables are refused" do
    Dir.mktmpdir do |dir|
      refused(/JSON/) { BillieJobGuard.check!(env(lease(dir, "not json")), now: NOW) }
      refused(/malformed/) { BillieJobGuard.check!(env(lease(dir, "[]")), now: NOW) }
      refused(/malformed/) { BillieJobGuard.check!(env(lease(dir, {"epoch" => 7})), now: NOW) }
      refused(/writable by others/) { BillieJobGuard.check!(env(lease(dir, signed, mode: 0o666)), now: NOW) }
      refused(/cannot be read/) { BillieJobGuard.check!(env(File.join(dir, "missing.json")), now: NOW) }
      refused(/regular file/) { BillieJobGuard.check!(env(dir), now: NOW) }
    end
    refused { BillieJobGuard.check!({"BILLIE_DB_PROVIDER" => "local-production"}) }
    refused { BillieJobGuard.check!({"BILLIE_JOB_EPOCH" => "7"}) }
    refused { BillieJobGuard.check!({"BILLIE_JOB_EPOCH" => "x", "BILLIE_JOB_LEASE_FILE" => "/x"}) }
    refused { BillieJobGuard.check!({"BILLIE_JOB_EPOCH" => "7", "BILLIE_JOB_LEASE_FILE" => "/x", "BILLIE_JOB_FENCE" => "1"}) }
  end

  test "clock skew, stale files and implausible validity are refused" do
    Dir.mktmpdir do |dir|
      refused(/future/) { BillieJobGuard.check!(env(lease(dir, signed(issued_offset: 30))), now: NOW) }
      assert_equal 7, BillieJobGuard.check!(env(lease(dir, signed(issued_offset: 2))), now: NOW)
      refused(/stale/) { BillieJobGuard.check!(env(lease(dir, signed(issued_offset: -120, valid_for: 300))), now: NOW) }
      refused(/implausibly/) { BillieJobGuard.check!(env(lease(dir, signed(valid_for: 3600))), now: NOW) }
      path = lease(dir, signed)
      refused(/stale|expired/) { BillieJobGuard.check!(env(path), now: NOW + 3600) }  # wall clock stepped forward
      refused(/future/) { BillieJobGuard.check!(env(path), now: NOW - 3600) }         # wall clock stepped back
    end
  end

  test "long-running services accept a newer epoch but never an older one" do
    Dir.mktmpdir do |dir|
      service = {"BILLIE_JOB_EPOCH_MODE" => "min"}
      assert BillieJobGuard.lease_permits?(env(lease(dir, signed(epoch: 9)), **service), now: NOW)
      assert_not BillieJobGuard.lease_permits?(env(lease(dir, signed(epoch: 6)), **service), now: NOW)
      refused(/epoch/) { BillieJobGuard.check!(env(lease(dir, signed(epoch: 9))), now: NOW) }  # a job needs the exact epoch
    end
  end

  test "the database must accept writes" do
    Dir.mktmpdir do |dir|
      connection = ActiveRecord::Base.connection
      assert_equal 7, BillieJobGuard.check!(env(lease(dir, signed)), connection: connection, now: NOW)
      connection.execute("SET LOCAL transaction_read_only = on")
      refused { BillieJobGuard.check!(env(lease(dir, signed)), connection: connection, now: NOW) }
    end
  end

  test "cloud mode checks the write fence row, a mismatch is refused and exits 0" do
    connection = ActiveRecord::Base.connection
    connection.execute("CREATE SCHEMA IF NOT EXISTS billie_release")
    connection.execute("CREATE TABLE billie_release.write_fence (id int PRIMARY KEY, epoch bigint, writer text)")
    connection.execute("INSERT INTO billie_release.write_fence VALUES (1, 4, 'cloud')")
    fence = {"BILLIE_JOB_EPOCH" => "4", "BILLIE_JOB_FENCE" => "1"}
    assert_equal 4, BillieJobGuard.check!(fence, connection: connection)
    refused { BillieJobGuard.check!(fence.merge("BILLIE_JOB_EPOCH" => "3"), connection: connection) }
    refused { BillieJobGuard.check!(fence) }
    connection.execute("UPDATE billie_release.write_fence SET writer = 'none', epoch = 5")
    refused { BillieJobGuard.check!(fence, connection: connection) }
    refused { BillieJobGuard.check!(fence.merge("BILLIE_JOB_EPOCH" => "5"), connection: connection) }
    assert_equal 0, BillieJobGuard.refused_exit_status(fence)
    assert_equal 1, BillieJobGuard.refused_exit_status("BILLIE_JOB_LEASE_FILE" => "/x")
    # a transaction of an enforcing cloud job re-reads the fence FOR SHARE (here directly through the hook)
    connection.execute("UPDATE billie_release.write_fence SET writer = 'cloud', epoch = 4")
    BillieJobGuard.enforce!(fence)
    assert_nothing_raised { BillieJobGuard.after_begin!(connection) }
    connection.execute("UPDATE billie_release.write_fence SET epoch = 5")
    refused(/write fence/) { BillieJobGuard.after_begin!(connection) }
  end

  test "required, still_owner and the thread permission follow the lease" do
    assert BillieJobGuard.required?("BILLIE_DB_PROVIDER" => "local-production")
    assert BillieJobGuard.required?("BILLIE_JOB_EPOCH" => "1")
    assert BillieJobGuard.required?("BILLIE_STANDBY_ROLE" => "standby")
    assert_not BillieJobGuard.required?({})
    Dir.mktmpdir do |dir|
      path = lease(dir, signed)
      assert BillieJobGuard.lease_permits?({"BILLIE_JOB_LEASE_FILE" => path}, now: NOW)
      assert BillieJobGuard.still_owner!(env(path), now: NOW)
      lease(dir, signed(writable: false))
      assert_not BillieJobGuard.lease_permits?({"BILLIE_JOB_LEASE_FILE" => path}, now: NOW)
      refused { BillieJobGuard.still_owner!(env(path), now: NOW) }
    end
    assert BillieJobGuard.lease_permits?({})
    assert_not BillieJobGuard.lease_permits?({"BILLIE_DB_PROVIDER" => "local-production"})
  end

  test "ApplicationJob runs only under a valid lease and aborts a job that loses it" do
    performed = []
    job_class = Class.new(ApplicationJob) { define_method(:perform) { |*| performed << :ran } }
    Dir.mktmpdir do |dir|
      path = lease(dir, signed(valid_for: 60, issued_offset: -1))
      live = env(path)
      Time.stub(:now, NOW) do
        BillieJobGuard.stub(:enforcing_env, nil) do
          assert_equal :ran, BillieJobGuard.guarded_perform(live) { :ran }
          lease(dir, signed(writable: false))
          assert_equal false, BillieJobGuard.guarded_perform(live) { raise "must not run" }
        end
      end
    end
    assert_equal [], performed
    assert job_class.new.respond_to?(:perform)
    assert_equal :plain, BillieJobGuard.guarded_perform({}) { :plain }  # no lease context: untouched
  end

  test "guard_side_effect! refuses once the lease is lost and is a no-op otherwise" do
    assert BillieJobGuard.guard_side_effect!("e-mail")
    Dir.mktmpdir do |dir|
      path = lease(dir, signed)
      BillieJobGuard.enforce!(env(path))
      assert BillieJobGuard.guard_side_effect!("e-mail", now: NOW)
      lease(dir, signed(valid_for: -1))
      refused(/e-mail refused/) { BillieJobGuard.guard_side_effect!("e-mail", now: NOW) }
    end
  end

  test "mid-job lease loss rolls the transaction back without committing" do
    Dir.mktmpdir do |dir|
      path = lease(dir, signed(valid_for: 60, issued_offset: -1))
      # The test fixture holds one shared connection inside an outer transaction (no real COMMIT), so open our own.
      connection = ActiveRecord::ConnectionAdapters::PostgreSQLAdapter.new(ActiveRecord::Base.connection_db_config.configuration_hash.dup)
      connection.connect!
      begin
        connection.execute("CREATE TEMP TABLE job_lease_probe (n int)")
        BillieJobGuard.enforce!(env(path))
        Time.stub(:now, NOW) do
          connection.transaction { connection.execute("INSERT INTO job_lease_probe VALUES (1)") }          # lease holds: commits
          refused(/lease/) do
            connection.transaction do
              connection.execute("INSERT INTO job_lease_probe VALUES (2)")
              lease(dir, signed(writable: false))   # the agent revokes the lease while the job runs
            end
          end
        end
        BillieJobGuard.stop_enforcing!
        assert_equal [1], connection.select_values("SELECT n FROM job_lease_probe ORDER BY n").map(&:to_i)
      ensure
        BillieJobGuard.stop_enforcing!
        connection.disconnect!
      end
    end
  end

  # The real rake task in its own process (the same entry the agent's jobs and the Cloud Run job definitions use).
  def run_guard(vars)
    env = {"RAILS_ENV" => "test", "BILLIE_JOB_EPOCH" => nil, "BILLIE_JOB_LEASE_FILE" => nil, "BILLIE_JOB_FENCE" => nil, "BILLIE_DB_PROVIDER" => nil}.merge(vars)
    out, status = Open3.capture2e(env, "bin/rails", "billie:job:guard", chdir: Rails.root.to_s)
    [out, status.exitstatus]
  end

  test "rake billie:job:guard: a refused local job fails, a refused cloud job exits 0, a good one passes" do
    require "open3"
    Dir.mktmpdir do |dir|
      out, code = run_guard("BILLIE_JOB_EPOCH" => "7", "BILLIE_JOB_LEASE_FILE" => File.join(dir, "none.json"))
      assert_equal 1, code
      assert_match(/Job refused/, out)
      # cloud: this database has no fence table (or a different epoch), so the job is skipped with exit 0
      out, code = run_guard("BILLIE_JOB_EPOCH" => "4", "BILLIE_JOB_FENCE" => "1")
      assert_equal 0, code
      assert_match(/Job skipped, no side effects/, out)
      path = lease(dir, signed(base: Time.now.utc, issued_offset: -1))
      out, code = run_guard("BILLIE_JOB_EPOCH" => "7", "BILLIE_JOB_LEASE_FILE" => path, "BILLIE_DB_PROVIDER" => nil)
      assert_equal 0, code, out
      assert_match(/verified \(epoch 7\)/, out)
    end
  end
end
