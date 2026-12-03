require "test_helper"

class Finance::InsightEventTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    @insight = Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: {}, generated_at: Time.current)
  end

  test "record! stamps the insight's user and defaults occurred_at to now" do
    event = Finance::InsightEvent.record!(@insight, "displayed")
    assert_equal @user.id, event.user_id
    assert_equal @insight.id, event.insight_id
    assert_in_delta Time.current.to_f, event.occurred_at.to_f, 2
  end

  test "rejects a kind outside the allowed lifecycle" do
    event = Finance::InsightEvent.new(user: @user, insight: @insight, kind: "ignored_forever", occurred_at: Time.current)
    refute event.valid?
    assert_includes event.errors[:kind], "is not included in the list"
  end

  test "records arbitrary small metadata per event" do
    event = Finance::InsightEvent.record!(@insight, "action_failed", metadata: {"reason" => "timeout"})
    assert_equal "timeout", event.reload.metadata["reason"]
  end

  test "latest_first orders by occurred_at descending" do
    older = Finance::InsightEvent.record!(@insight, "displayed", occurred_at: 2.days.ago)
    newer = Finance::InsightEvent.record!(@insight, "opened", occurred_at: 1.hour.ago)
    assert_equal [newer, older], Finance::InsightEvent.where(id: [older.id, newer.id]).latest_first.to_a
  end
end
