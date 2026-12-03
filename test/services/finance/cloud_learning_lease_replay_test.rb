require "test_helper"
require_relative "../../support/managed_ai_helpers"

class Finance::CloudLearningLeaseReplayTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  test "a late cloud nomination cannot publish or undo a replacement worker's success" do
    owner = create(:onboarded_user, :with_managed_ai_consent)
    preference = Ai::Preference.for(owner)
    preference.update!(monthly_token_limit: 10_000, monthly_spend_limit_micros: 10_000)

    with_managed do
      cloud = Finance::CloudLearning
      receipt = cloud.authorization(owner, cloud.target(owner))
      owner.with_lock { cloud.configure!(owner, preference, receipt) }
      scope = Finance::LearningScope.for_user(owner)
      scope.record!("decision_feedback")
      scope.update!(next_cloud_learning_due_at: 1.second.ago)
      cursor = scope.reload.evidence_cursor
      version = owner.reload.finance_knowledge_version

      last_month = Date.current.beginning_of_month.prev_month
      snapshot = {missing_valuations: 0, monthly: [
        {month: last_month.prev_month, net: -1, expenses: 1},
        {month: last_month, net: -1, expenses: 2}
      ]}
      calls = 0
      expired_id = nil
      replacement_due = nil
      transport = ->(user:, request:, target:, authorize:) {
        calls += 1
        assert_equal 1, calls, "the replacement must respect the consumed monthly nomination slot"
        assert_equal owner.id, user.id
        assert authorize.call
        expired_id = scope.reload.active_learning_run_id
        scope.update!(learning_lease_expires_at: 1.second.ago)
        assert_equal({completed_batches: 1, skipped_batches: 0, failed_batches: 0}, Finance::LearningOrchestrator.tick_report)
        replacement_due = scope.reload.next_cloud_learning_due_at
        refute authorize.call, "the original run lost its lease"
        Ai::Gateway::Result.new(response: Ai::Response.new(text: {pattern: "pattern/net_outflow"}.to_json),
          target: target, usage_event_ids: [])
      }

      stub_method(Finance::Snapshot, :new, Struct.new(:to_h).new(snapshot)) do
        stub_method(Ai::Gateway, :complete, transport) do
          assert_equal({completed_batches: 0, skipped_batches: 1, failed_batches: 0}, Finance::LearningOrchestrator.tick_report)
          assert_equal({completed_batches: 0, skipped_batches: 0, failed_batches: 0}, Finance::LearningOrchestrator.tick_report)
          assert_equal 0, Finance::LearningQueue.tick, "the replacement consumed the evidence"
        end
      end

      assert_equal 1, calls
      assert_equal "expired", scope.runs.find(expired_id).status
      assert_equal "succeeded", scope.runs.where.not(id: expired_id).sole.status
      assert_equal cursor, scope.reload.last_processed_evidence_cursor
      assert_equal replacement_due, scope.next_cloud_learning_due_at
      assert_nil scope.retry_at
      assert_equal 0, scope.learning_queue.reload.failures
      assert_nil Finance::Knowledge.head(owner, "pattern/net_outflow")
      assert_equal version, owner.reload.finance_knowledge_version
    end
  end
end
