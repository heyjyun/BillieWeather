require "test_helper"

class Finance::InsightActionTrackingTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    @insight = Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: {}, generated_at: Time.current)
  end

  test "records initiated then completed and advances action_state on success" do
    result = Finance::InsightActionTracking.around(@insight) { 42 }
    assert_equal 42, result
    assert_equal "action_completed", @insight.reload.action_state
    assert_equal %w[action_initiated action_completed], Finance::InsightEvent.where(insight: @insight).order(:id).pluck(:kind)
  end

  test "records initiated then failed, advances action_state, and re-raises on error" do
    assert_raises(RuntimeError) do
      Finance::InsightActionTracking.around(@insight) { raise "boom" }
    end
    assert_equal "action_failed", @insight.reload.action_state
    kinds = Finance::InsightEvent.where(insight: @insight).order(:id).pluck(:kind)
    assert_equal %w[action_initiated action_failed], kinds
    failed_event = Finance::InsightEvent.where(insight: @insight, kind: "action_failed").last
    assert_equal "RuntimeError", failed_event.metadata["error_class"]
  end

  test "passes through caller-supplied metadata on every recorded event" do
    Finance::InsightActionTracking.around(@insight, metadata: {"action_type" => "create_budget"}) { true }
    Finance::InsightEvent.where(insight: @insight).each { |event| assert_equal "create_budget", event.metadata["action_type"] }
  end

  test "split lifecycle: mark_initiated! then mark_completed! records the same two events as around" do
    Finance::InsightActionTracking.mark_initiated!(@insight, metadata: {"execution_id" => "exec-1"})
    assert_equal "action_initiated", @insight.reload.action_state
    Finance::InsightActionTracking.mark_completed!(@insight, metadata: {"execution_id" => "exec-1"})
    assert_equal "action_completed", @insight.reload.action_state
    assert_equal %w[action_initiated action_completed], Finance::InsightEvent.where(insight: @insight).order(:id).pluck(:kind)
  end

  test "split lifecycle: mark_initiated! then mark_failed! records failure, never completion" do
    Finance::InsightActionTracking.mark_initiated!(@insight)
    Finance::InsightActionTracking.mark_failed!(@insight, metadata: {"reason" => "stale_preview"})
    assert_equal "action_failed", @insight.reload.action_state
    assert_equal %w[action_initiated action_failed], Finance::InsightEvent.where(insight: @insight).order(:id).pluck(:kind)
  end
end
