require "test_helper"

# Production uses the :inline adapter, which cannot schedule a delayed retry (enqueue_at raises
# NotImplementedError). A failing retention run must surface its real error there, not NotImplementedError
# (project-wide audit A07/A13 moderate finding, same class as the AccountingPostJob fix).
class BillieCommandRetentionJobInlineRetryTest < ActiveSupport::TestCase
  setup do
    @previous = BillieCommand::RetentionJob.queue_adapter
  end

  teardown { BillieCommand::RetentionJob.queue_adapter = @previous }

  test "under the inline adapter a failing run raises the original error, not NotImplementedError" do
    BillieCommand::RetentionJob.queue_adapter = ActiveJob::QueueAdapters::InlineAdapter.new
    BillieCommand::Observability::Retention.stub(:call, ->(*) { raise ArgumentError, "retention boom" }) do
      error = assert_raises(ArgumentError) { BillieCommand::RetentionJob.perform_later }
      assert_equal "retention boom", error.message
    end
  end

  test "under a real queue the failure is still scheduled for retry" do
    BillieCommand::RetentionJob.queue_adapter = :test
    adapter = BillieCommand::RetentionJob.queue_adapter
    job = BillieCommand::RetentionJob.new
    BillieCommand::Observability::Retention.stub(:call, ->(*) { raise ArgumentError, "retention boom" }) do
      assert_nothing_raised { job.perform_now }
    end
    assert_equal 1, adapter.enqueued_jobs.size
    assert adapter.enqueued_jobs.first[:at].present?, "the retry must be delayed"
  end
end
