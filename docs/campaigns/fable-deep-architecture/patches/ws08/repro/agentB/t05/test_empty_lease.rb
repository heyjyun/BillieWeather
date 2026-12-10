# fd08/agentB finding 05: an empty lease file must be refused as Refused (like the Python guard), not raise TypeError.
#   ruby test_empty_lease.rb <path to billie_job_guard.rb>
require "minitest/autorun"
require "tempfile"
require File.expand_path(ARGV.fetch(0))
class EmptyLease < Minitest::Test
  def test_empty_lease_file_is_refused
    f = Tempfile.new("lease"); f.close
    assert_raises(BillieJobGuard::Refused) { BillieJobGuard.verify_lease!(f.path, epoch: 7, env: {}) }
    assert_equal false, BillieJobGuard.lease_permits?({"BILLIE_JOB_LEASE_FILE" => f.path, "BILLIE_DB_PROVIDER" => "local-production"})
  end
end
