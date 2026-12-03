require "test_helper"
require_relative "../../support/billie_method_stub"

class Finance::LearningWorkerFairnessTest < ActiveSupport::TestCase
  include BillieMethodStub

  test "an eligible retry does not monopolize a single worker slot while a healthy overdue book is waiting" do
    oldest = create(:onboarded_user, email: "oldest-#{SecureRandom.uuid}@example.com")
    healthy = create(:onboarded_user, email: "healthy-#{SecureRandom.uuid}@example.com")
    old_scope = overdue_scope(oldest, 3.days.ago)
    healthy_scope = overdue_scope(healthy, 2.days.ago)
    evaluate = Finance::LearningOrchestrator.method(:evaluate_book)
    failing_book = ->(user, run, proposal) {
      raise ActiveRecord::Deadlocked if user.id == oldest.id
      evaluate.call(user, run, proposal)
    }

    stub_method(Finance::LearningOrchestrator, :evaluate_book, failing_book) do
      assert_equal({completed_batches: 0, skipped_batches: 0, failed_batches: 1}, Finance::LearningOrchestrator.tick_report(limit: 1))
      assert_equal "failed", old_scope.runs.sole.status
      assert_empty healthy_scope.runs
      # Model a subsequent scheduler invocation after the retry delay elapsed.
      # Both books are eligible and the failing book still has the oldest deadline.
      old_scope.update!(retry_at: 1.minute.ago)
      assert_equal 1, Finance::LearningQueue.tick(limit: 1)
    end

    assert_equal "succeeded", healthy_scope.runs.sole.status
    assert_equal healthy_scope.evidence_cursor, healthy_scope.reload.last_processed_evidence_cursor
    assert_equal 0, old_scope.reload.last_processed_evidence_cursor
    assert_equal 1, old_scope.runs.count
    assert_empty healthy.ai_usage_events
    assert_empty oldest.ai_usage_events
  end

  test "two failed batches retain their evidence until a single successful recovery clears the backoff" do
    owner = create(:onboarded_user)
    scope = overdue_scope(owner, 10.minutes.ago)
    worker = Finance::LearningOrchestrator
    stub_method(worker, :evaluate_book, ->(*) { raise ActiveRecord::Deadlocked }) do
      2.times do |index|
        assert_equal 1, worker.tick_report(limit: 1)[:failed_batches]
        scope.reload
        assert_equal scope.retry_at, worker.report(scope)[:cloud_retry_after]
        assert_equal 0, worker.tick_report(limit: 1).values.sum
        assert_equal index + 1, scope.runs.where(status: "failed").count
        assert_equal 0, scope.last_processed_evidence_cursor
        scope.update!(retry_at: 1.second.ago)
      end
    end
    assert_nil worker.report(scope)[:cloud_retry_after]
    assert_equal 1, worker.tick(limit: 1)
    assert_nil scope.reload.retry_at
    assert_equal 0, scope.learning_queue.reload.failures
    assert_equal scope.evidence_cursor, scope.last_processed_evidence_cursor
    assert_equal 0, worker.tick(limit: 1)
    assert_empty owner.ai_usage_events
  end

  test "attended replay rejects an obsolete evidence cursor or knowledge revision" do
    owner = create(:onboarded_user)
    worker = Finance::LearningOrchestrator
    scope = overdue_scope(owner, 10.minutes.ago)
    failed = worker.claim(scope, source: "cloud", actor: nil, request_id: SecureRandom.uuid)
    worker.fail_run(scope, failed)
    owner.increment!(:finance_knowledge_version)
    assert_nil worker.report(scope)[:replayable_cloud_run_id]
    assert_raises(worker::Conflict) { worker.claim(scope, source: "local", actor: owner, request_id: SecureRandom.uuid, replay_of: failed.id) }
    owner.decrement!(:finance_knowledge_version)
    scope.record!("decision_feedback")
    assert_raises(worker::Conflict) { worker.claim(scope, source: "local", actor: owner, request_id: SecureRandom.uuid, replay_of: failed.id) }
    assert_nil scope.reload.active_learning_run_id
  end

  private

  def overdue_scope(owner, deadline)
    scope = Finance::LearningScope.for_user(owner)
    scope.record!("decision_feedback")
    scope.update!(next_cloud_learning_due_at: deadline)
    scope
  end
end
