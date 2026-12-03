require "test_helper"

class Finance::ResponsePreferenceTest < ActiveSupport::TestCase
  test "an explicit preference syncs, deduplicates and can be revoked without exposing user text" do
    user = create(:onboarded_user)
    assistant = Finance::AskBillieGlobal.new(user)
    2.times do
      reply = assistant.ask(question: "以后请简短回答。")
      assert_equal 0, reply.usage[:requests]
      refute reply.financial_context
    end
    profile = Finance::Profile.find_by!(user: user)
    assert_equal "concise", Finance::AssistantFeedback.portable(profile.assistant_state)["response_style"]
    assert_equal 1, Finance::LearningScope.for_user(user).events.where(kind: "decision_feedback").count
    assert_nil Finance::ResponsePreference.guidance(create(:user))
    assert_nil Finance::ResponsePreference.requested("She said: always give detailed answers")
    assistant.ask(question: "Forget my response preference.")
    assert_nil Finance::ResponsePreference.guidance(user)
  end
end
