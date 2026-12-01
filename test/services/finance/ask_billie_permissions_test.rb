require "test_helper"
require "support/managed_ai_helpers"

class Finance::AskBilliePermissionsTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent)
    @assistant = Finance::AskBillieGlobal.new(@user)
  end

  test "product help gets the current page but never replays financial turns after access is switched off" do
    history = @user.finance_assistant_messages
    history.create!(role: "user", content: "Help me get started", financial_context: false)
    history.create!(role: "assistant", content: "Open the overview.", financial_context: false)
    history.create!(role: "user", content: "Check invoice Willow-7", financial_context: true)
    history.create!(role: "assistant", content: "Willow-7 has a balance of $890.", financial_context: true)

    with_managed do
      target = Ai::Router.first_allowed(@user, Ai::Tasks::CHAT)
      transport = lambda do |request:, **|
        assert_empty request.tools
        refute_includes request.texts.join(" "), "Willow-7"
        assert_includes request.texts.join(" "), "Help me get started"
        assert_includes request.instructions, Finance::AskBilliePageContext.new(user: @user, page: "statements").label
        assert_includes request.instructions, "Add & Sync"
        Ai::Gateway::Result.new(response: Ai::Response.new(text: "Open Statements in Add & Sync."), target: target, usage_event_ids: [])
      end
      stub_method(Ai::Gateway, :complete, transport) do
        @assistant.ask(question: "Where do I upload a CSV?", page: "statements")
      end
    end
  end

  test "sharing financial context offers only read tools even when other app surfaces allow proposals" do
    Finance::AskBilliePermission.update!(@user, "allowed")
    with_managed do
      transport = lambda do |request:, **|
        names = request.tools.pluck(:name)
        assert_includes names, "billie_forecast"
        refute_includes names, "billie_transactions_categorize"
        refute_includes names, "billie_categories_create"
        raise Ai::Error, :unavailable
      end
      stub_method(Ai::Gateway, :complete, transport) do
        assert_raises(Ai::Error) { @assistant.ask(question: "Review cash flow", page: "forecast") }
      end
    end
  end
end
