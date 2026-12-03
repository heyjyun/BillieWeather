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

  test "exhausted cloud retries stop only the affected input and attended recovery records its lineage" do
    owner = create(:onboarded_user)
    scope = overdue_scope(owner, 4.days.ago)
    worker = Finance::LearningOrchestrator
    stub_method(worker, :max_cloud_failures, 2) do
      stub_method(worker, :evaluate_book, ->(*) { raise ActiveRecord::Deadlocked }) do
        assert_equal 1, worker.tick_report(limit: 1)[:failed_batches]
        scope.update!(retry_at: 1.minute.ago)
        assert_equal 1, worker.tick_report(limit: 1)[:failed_batches]
      end
    end
    state = worker.report(scope)
    assert state[:cloud_retry_held]
    assert_nil state[:cloud_retry_after]
    failed = scope.runs.find(state[:replayable_cloud_run_id])
    assert_equal 2, failed.statistics.fetch("cloud_failure_count")
    assert_raises(worker::Conflict) { worker.claim(scope, source: "cloud", actor: nil, request_id: SecureRandom.uuid) }
    healthy = overdue_scope(create(:onboarded_user), 1.day.ago)
    assert_equal 1, worker.tick(limit: 1)
    assert_equal "succeeded", healthy.runs.sole.status
    assert_equal 2, scope.runs.count
    local = worker.claim(scope, source: "local", actor: owner, request_id: SecureRandom.uuid, replay_of: failed.id)
    worker.complete(scope, local.id, source: "local", actor: owner, proposal: {"action" => "validate_candidates", "versions" => []})
    refute worker.report(scope)[:cloud_retry_held]
    assert_equal local.id, failed.reload.statistics.fetch("resolved_by")
    assert_equal "failed", failed.status
  end

  test "fresh reviewed global evidence can proceed after repeated errors on an earlier sealed range" do
    worker = Finance::LearningOrchestrator
    scope = Finance::ReviewedKnowledge.refresh!
    scope.record!("reviewed_catalog") unless scope.evidence_cursor > scope.last_processed_evidence_cursor
    scope.update!(next_cloud_learning_due_at: 1.day.ago)
    run = worker.claim(scope, source: "cloud", actor: nil, request_id: SecureRandom.uuid)
    stub_method(worker, :max_cloud_failures, 1) { worker.fail_run(scope, run) }
    assert worker.report(scope)[:cloud_retry_held]
    scope.record!("reviewed_catalog")
    refute worker.report(scope)[:cloud_retry_held]
    assert_equal 1, worker.tick(limit: 1)
    assert_equal "failed", run.reload.status
    assert_equal scope.evidence_cursor, scope.reload.last_processed_evidence_cursor
  end

  private

  def overdue_scope(owner, deadline)
    scope = Finance::LearningScope.for_user(owner)
    scope.record!("decision_feedback")
    scope.update!(next_cloud_learning_due_at: deadline)
    scope
  end
end
