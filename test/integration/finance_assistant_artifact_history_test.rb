require "test_helper"
require "support/managed_ai_helpers"

class FinanceAssistantArtifactHistoryTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieMethodStub
  include ManagedAiHelpers

  test "Web history restores only the owner's authorized monthly comparison and clearing removes the stored turn" do
    owner, other = %w[primary other].map do |label|
      create(:onboarded_user, :with_managed_ai_consent, email: "#{label}-#{SecureRandom.uuid}@example.com", usage_region: "US")
    end
    legacy = owner.finance_assistant_messages.create!(role: "assistant", content: "Legacy answer", page: "dashboard", financial_context: true)
    foreign = other.finance_assistant_messages.create!(role: "assistant", content: "Other answer", page: "dashboard", financial_context: true)
    Finance::AskBilliePermission.update!(owner, "allowed")
    sign_in owner

    monthly = {currency: "USD", monthly: [{month: "2026-10-01", income: "17.01", expenses: "4.09", net: "12.92"}]}
    answer = {answer: "October comparison", provider: "Synthetic", monthly_summary: monthly}
    tool_result = Object.new
    tool_result.define_singleton_method(:call) { |**| answer }

    with_managed do
      stub_method(Finance::AskBillie, :new, ->(_user) { tool_result }) do
        post finance_assistant_messages_path(locale: "en"), params: {question: "Compare my October income and expenses", page: "dashboard"}, as: :json
      end
      assert_response :success
      live = response.parsed_body
      assert_equal "17.01", live.fetch("monthly_summary").fetch("monthly").sole.fetch("income")
      stored = owner.finance_assistant_messages.find_by!(role: "assistant", content: "October comparison")
      rows = fetch_history
      assert_empty rows.select { |row| row["id"] == foreign.id }
      historic = rows.find { |row| row.fetch("id") == stored.id }
      assert historic, "saved response missing from history"
      assert_equal "USD", historic.fetch("monthly_summary").fetch("currency")
      assert_equal ["2026-10-01", "17.01", "4.09"], historic.fetch("monthly_summary").fetch("monthly").sole.values_at("month", "income", "expenses")
      assert_equal live.fetch("layout"), historic.fetch("layout")
      assert_includes historic.fetch("layout").fetch("blocks").pluck("type"), "monthly_comparison"
      narrative = rows.find { |row| row.fetch("id") == legacy.id }
      assert_equal "Legacy answer", narrative.fetch("content")
      assert_nil narrative["monthly_summary"]
      refute_includes Array(narrative.dig("layout", "blocks")).pluck("type"), "monthly_comparison"

      patch finance_assistant_permission_path(locale: "en"), params: {state: "denied"}, as: :json
      assert_response :success
      fetch_history.each do |row|
        assert_nil row["monthly_summary"]
        refute_includes Array(row.dig("layout", "blocks")).pluck("type"), "monthly_comparison"
      end

      delete finance_assistant_messages_path(locale: "en"), as: :json
      assert_response :success
      assert_empty fetch_history
      refute Finance::AssistantMessage.exists?(stored.id)
      assert Finance::AssistantMessage.exists?(foreign.id)
    end
  end

  private

  def fetch_history
    get finance_assistant_path(locale: "en"), as: :json
    assert_response :success
    response.parsed_body.fetch("messages")
  end
end
