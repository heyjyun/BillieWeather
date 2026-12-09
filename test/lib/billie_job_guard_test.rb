require "test_helper"
require "tmpdir"
require Rails.root.join("lib/billie_job_guard").to_s

class BillieJobGuardTest < ActiveSupport::TestCase
  NOW = Time.utc(2026, 12, 9, 12, 0, 0)

  def lease(dir, body, mode: 0o600)
    path = File.join(dir, "lease.json")
    File.write(path, body.is_a?(String) ? body : JSON.generate(body))
    File.chmod(mode, path)
    path
  end

  def good = {"epoch" => 7, "writer" => "local", "writable" => true, "lease_expires_at" => (NOW + 60).to_i}

  def env(path, epoch = "7") = {"BILLIE_JOB_EPOCH" => epoch, "BILLIE_JOB_LEASE_FILE" => path, "BILLIE_DB_PROVIDER" => "local-production"}

  test "a job runs only with the current epoch in a valid, unexpired, writable local lease" do
    Dir.mktmpdir do |dir|
      assert_equal 7, BillieJobGuard.check!(env(lease(dir, good)), now: NOW)
      assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(env(lease(dir, good), "6"), now: NOW) }
      assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(env(lease(dir, good.merge("epoch" => 8))), now: NOW) }
      assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(env(lease(dir, good.merge("writable" => false))), now: NOW) }
      assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(env(lease(dir, good.merge("writer" => "cloud"))), now: NOW) }
      assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(env(lease(dir, good.merge("lease_expires_at" => (NOW - 1).to_i))), now: NOW) }
      assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(env(lease(dir, good.merge("lease_expires_at" => "soon"))), now: NOW) }
      assert_equal 7, BillieJobGuard.check!(env(lease(dir, good.merge("lease_expires_at" => (NOW + 5).iso8601))), now: NOW)
    end
  end

  test "bad files and missing variables are refused" do
    Dir.mktmpdir do |dir|
      assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(env(lease(dir, "not json")), now: NOW) }
      assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(env(lease(dir, "[]")), now: NOW) }
      assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(env(lease(dir, good, mode: 0o666)), now: NOW) }
      assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(env(File.join(dir, "missing.json")), now: NOW) }
      assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(env(dir), now: NOW) }
    end
    assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!({"BILLIE_DB_PROVIDER" => "local-production"}) }
    assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!({"BILLIE_JOB_EPOCH" => "7"}) }
    assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!({"BILLIE_JOB_EPOCH" => "x", "BILLIE_JOB_LEASE_FILE" => "/x"}) }
    assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!({"BILLIE_JOB_EPOCH" => "7", "BILLIE_JOB_LEASE_FILE" => "/x", "BILLIE_JOB_FENCE" => "1"}) }
  end

  test "the database must accept writes" do
    Dir.mktmpdir do |dir|
      connection = ActiveRecord::Base.connection
      assert_equal 7, BillieJobGuard.check!(env(lease(dir, good)), connection: connection, now: NOW)
      connection.execute("SET LOCAL transaction_read_only = on")
      assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(env(lease(dir, good)), connection: connection, now: NOW) }
    end
  end

  test "cloud mode checks the write fence row" do
    connection = ActiveRecord::Base.connection
    connection.execute("CREATE SCHEMA IF NOT EXISTS billie_release")
    connection.execute("CREATE TABLE billie_release.write_fence (id int PRIMARY KEY, epoch bigint, writer text)")
    connection.execute("INSERT INTO billie_release.write_fence VALUES (1, 4, 'cloud')")
    fence = {"BILLIE_JOB_EPOCH" => "4", "BILLIE_JOB_FENCE" => "1"}
    assert_equal 4, BillieJobGuard.check!(fence, connection: connection)
    assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(fence.merge("BILLIE_JOB_EPOCH" => "3"), connection: connection) }
    assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(fence) }
    connection.execute("UPDATE billie_release.write_fence SET writer = 'none', epoch = 5")
    assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(fence, connection: connection) }
    assert_raises(BillieJobGuard::Refused) { BillieJobGuard.check!(fence.merge("BILLIE_JOB_EPOCH" => "5"), connection: connection) }
  end

  test "required, still_owner and the thread permission follow the lease" do
    assert BillieJobGuard.required?("BILLIE_DB_PROVIDER" => "local-production")
    assert BillieJobGuard.required?("BILLIE_JOB_EPOCH" => "1")
    assert BillieJobGuard.required?("BILLIE_STANDBY_ROLE" => "standby")
    assert_not BillieJobGuard.required?({})
    Dir.mktmpdir do |dir|
      path = lease(dir, good)
      assert BillieJobGuard.lease_permits?({"BILLIE_JOB_LEASE_FILE" => path}, now: NOW)
      assert BillieJobGuard.still_owner!(env(path), now: NOW)
      lease(dir, good.merge("writable" => false))
      assert_not BillieJobGuard.lease_permits?({"BILLIE_JOB_LEASE_FILE" => path}, now: NOW)
      assert_raises(BillieJobGuard::Refused) { BillieJobGuard.still_owner!(env(path), now: NOW) }
    end
    assert BillieJobGuard.lease_permits?({})
    assert_not BillieJobGuard.lease_permits?({"BILLIE_DB_PROVIDER" => "local-production"})
  end
end
