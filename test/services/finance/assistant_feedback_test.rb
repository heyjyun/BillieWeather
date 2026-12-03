require "test_helper"

class Finance::AssistantFeedbackTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    @profile = Finance::Profile.find_or_create_by!(user: @user)
    @insight = Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: {}, generated_at: Time.current)
  end

  test "existing status-based subjects are unaffected by the new insight namespaces" do
    state = Finance::AssistantFeedback.apply(@profile, "reconcile:1", {"status" => "dismissed"})
    assert_equal "dismissed", state["reconcile:1"]["status"]
  end

  test "records a thumbs-up rating with an allowlisted reason" do
    state = Finance::AssistantFeedback.apply(@profile, "insight_rating:#{@insight.id}", {"rating" => "helpful", "reasons" => ["clear_explanation"], "note" => "Great"})
    stored = state["insight_rating:#{@insight.id}"]
    assert_equal "helpful", stored["rating"]
    assert_equal ["clear_explanation"], stored["reasons"]
    assert_equal "Great", stored["note"]
  end

  test "drops reasons that don't match the rating's allowlist instead of failing the whole write" do
    state = Finance::AssistantFeedback.apply(@profile, "insight_rating:#{@insight.id}", {"rating" => "helpful", "reasons" => ["incorrect_information", "clear_explanation"]})
    assert_equal ["clear_explanation"], state["insight_rating:#{@insight.id}"]["reasons"]
  end

  test "a negative rating only accepts negative reasons" do
    state = Finance::AssistantFeedback.apply(@profile, "insight_rating:#{@insight.id}", {"rating" => "not_helpful", "reasons" => ["too_repetitive", "clear_explanation"]})
    assert_equal ["too_repetitive"], state["insight_rating:#{@insight.id}"]["reasons"]
  end

  test "rejects an unknown rating value" do
    assert_raises(Finance::AssistantFeedback::Invalid) do
      Finance::AssistantFeedback.apply(@profile, "insight_rating:#{@insight.id}", {"rating" => "meh"})
    end
  end

  test "a user can change their rating" do
    key = "insight_rating:#{@insight.id}"
    Finance::AssistantFeedback.apply(@profile, key, {"rating" => "helpful"})
    state = Finance::AssistantFeedback.apply(@profile, key, {"rating" => "not_helpful", "reasons" => ["poor_timing"]})
    assert_equal "not_helpful", state[key]["rating"]
  end

  test "a user can withdraw their rating entirely" do
    key = "insight_rating:#{@insight.id}"
    Finance::AssistantFeedback.apply(@profile, key, {"rating" => "helpful"})
    state = Finance::AssistantFeedback.apply(@profile, key, nil)
    refute state.key?(key)
  end

  test "writing the same rating twice only records one learning signal" do
    key = "insight_rating:#{@insight.id}"
    assert_difference("Finance::LearningEvent.count", 1) do
      Finance::AssistantFeedback.apply(@profile, key, {"rating" => "helpful"})
      Finance::AssistantFeedback.apply(@profile, key, {"rating" => "helpful"})
    end
  end

  test "truncates an overlong free-text note instead of rejecting it" do
    key = "insight_rating:#{@insight.id}"
    state = Finance::AssistantFeedback.apply(@profile, key, {"rating" => "helpful", "note" => "a" * 5000})
    assert_equal 300, state[key]["note"].length
  end

  test "an insight's dismiss/defer status is portable (synced to native/desktop clients) unlike other per-record subjects" do
    state = Finance::AssistantFeedback.apply(@profile, "insight:#{@insight.id}", {"status" => "dismissed"}, portable_only: true)
    assert_equal "dismissed", state["insight:#{@insight.id}"]["status"]
  end

  test "other per-record subjects stay off the portable device-sync endpoint" do
    assert_raises(Finance::AssistantFeedback::Invalid) do
      Finance::AssistantFeedback.apply(@profile, "reconcile:1", {"status" => "dismissed"}, portable_only: true)
    end
  end

  test "an insight rating is portable even though reasons/ratings are a different shape than status" do
    state = Finance::AssistantFeedback.apply(@profile, "insight_rating:#{@insight.id}", {"rating" => "helpful"}, portable_only: true)
    assert_equal "helpful", state["insight_rating:#{@insight.id}"]["rating"]
  end

  test "portable(state) surfaces dismissed/deferred insight status and any insight rating, but not other per-record subjects" do
    Finance::AssistantFeedback.apply(@profile, "insight:#{@insight.id}", {"status" => "deferred", "until" => 1.day.from_now.to_i * 1000})
    Finance::AssistantFeedback.apply(@profile, "insight_rating:#{@insight.id}", {"rating" => "not_helpful", "reasons" => ["poor_timing"]})
    Finance::AssistantFeedback.apply(@profile, "reconcile:1", {"status" => "dismissed"})
    portable = Finance::AssistantFeedback.portable(@profile.reload.assistant_state)
    assert_equal "deferred", portable["insight:#{@insight.id}"]["status"]
    assert_equal "not_helpful", portable["insight_rating:#{@insight.id}"]["rating"]
    refute portable.key?("reconcile:1")
  end
end
