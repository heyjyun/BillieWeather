require "test_helper"

class AssistantMessageRatingsTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  test "ordinary members can rate and withdraw their own answers with no diagnostic collection" do
    user = create(:onboarded_user)
    answer = user.finance_assistant_messages.create!(role: "assistant", content: "Synthetic answer")
    url = finance_assistant_message_rating_path(id: answer.id)
    sign_in create(:onboarded_user)
    put url, params: {rating: "helpful"}, as: :json
    assert_response :not_found
    sign_out :user
    sign_in user
    put url, params: {rating: "helpful", diagnostics: "private"}, as: :json
    assert_response :success
    assert_equal({answer.id.to_s => "helpful"}, Finance::MessageRating.history(user))
    assert_no_difference("Finance::LearningEvent.count") { put url, params: {rating: "helpful"}, as: :json }
    delete url, as: :json
    assert_response :success
    assert_empty Finance::MessageRating.history(user)
    put url, params: {rating: "not_helpful"}, as: :json
    delete finance_assistant_messages_path, as: :json
    assert_response :success
    assert_empty Finance::MessageRating.history(user)
    assert_empty user.finance_assistant_messages
  end
end
