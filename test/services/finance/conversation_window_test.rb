require "test_helper"

class Finance::ConversationWindowTest < ActiveSupport::TestCase
  test "bounds UTF-8 history and keeps the current question without an orphan reply" do
    messages = [{role: "user", content: "旧" * 1500}, {role: "assistant", content: "答" * 4000},
      {role: "user", content: "继续"}]
    assert_equal [messages.last], Finance::ConversationWindow.call(messages)
    assert_equal messages.last[:content], "继续"
  end
end
