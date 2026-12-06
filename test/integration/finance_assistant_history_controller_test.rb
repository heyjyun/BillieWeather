require "test_helper"

class FinanceAssistantHistoryControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  BOOK = "0b6f0c3e-6a3a-4b8e-9d57-1f2c3d4e5f60"

  setup do
    @owner, @other = 2.times.map { create(:onboarded_user) }
    @web = @owner.finance_assistant_messages.create!(role: "user", content: "web question")
    @book_turn = @owner.finance_assistant_messages.create!(role: "user", content: "app question", book_key: "book:#{BOOK}")
    @foreign = @other.finance_assistant_messages.create!(role: "user", content: "foreign secret")
  end

  test "an unauthenticated visitor is refused every history endpoint" do
    get finance_assistant_history_export_path
    assert_includes [301, 302, 401], response.status
    delete finance_assistant_history_path
    assert_includes [301, 302, 401], response.status
    delete finance_assistant_history_message_path(id: @web.id)
    assert_includes [301, 302, 401], response.status
    assert_equal 1, @owner.finance_assistant_messages.where(content: "web question").count
  end

  test "export is a no-store JSON download of the person's own conversations in every book" do
    sign_in @owner
    get finance_assistant_history_export_path
    assert_response :success
    assert_match(/attachment/, response.headers["Content-Disposition"])
    assert_match(/no-store/, response.headers["Cache-Control"])
    body = JSON.parse(response.body)
    assert_equal "billieweather-ask-billie-history/1", body["format"]
    assert_equal ["website", BOOK].sort, body["conversations"].pluck("book").sort
    refute_includes response.body, "foreign secret"
    assert_includes response.body, "app question"
  end

  test "deleting a turn removes only the person's own turn; a foreign id is a 404" do
    sign_in @owner
    delete finance_assistant_history_message_path(id: @foreign.id), as: :json
    assert_response :not_found
    assert Finance::AssistantMessage.exists?(@foreign.id)
    delete finance_assistant_history_message_path(id: @book_turn.id), as: :json
    assert_response :not_found, "a book turn is not addressable without its book"
    delete finance_assistant_history_message_path(id: @book_turn.id, book: BOOK), as: :json
    assert_response :success
    assert_not Finance::AssistantMessage.exists?(@book_turn.id)
    delete finance_assistant_history_message_path(id: @web.id), as: :json
    assert_response :success
    delete finance_assistant_history_message_path(id: @web.id, book: "not-a-uuid"), as: :json
    assert_response :unprocessable_entity
  end

  test "delete-all clears every book of the person and nobody else's" do
    sign_in @owner
    delete finance_assistant_history_path, as: :json
    assert_response :success
    assert_equal 2, response.parsed_body["deleted"]
    assert_empty @owner.finance_assistant_messages
    assert_equal 1, @other.finance_assistant_messages.count
  end
end
