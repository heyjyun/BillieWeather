require "test_helper"
require "support/managed_ai_helpers"

class Ai::TaskUsageTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  test "the real financial chat response totals actual costs once and does not present missing evidence as zero" do
    user = create(:onboarded_user)
    rows = [75, 0].map do |actual|
      user.ai_usage_events.create!(route: "managed", provider: "fixture", task: "chat", status: "ok", created_at: Time.current,
        provider_attempts: 1, usage_reported: true, input_tokens: 2, output_tokens: 1, cost_micros: 5, estimated_cost_micros: 5,
        actual_cost_micros: actual, accounted_cost_micros: actual)
    end
    ids = [rows.first.id, rows.first.id, rows.last.id]
    result = Ai::Agent::Result.new(text: "Synthetic answer", provider_name: "fixture", proposals: [], sources: [],
      monthly_summary: nil, tool_calls: [], usage_event_ids: ids)
    mock_agent = Object.new
    mock_agent.define_singleton_method(:run) { |**| result }
    stub_method(Ai::Agent, :new, mock_agent) do
      chat = Finance::AskBillie.new(user)
      ask = -> { chat.call(messages: [{"role" => "user", "content" => "Synthetic"}], consent: true)[:usage] }
      assert_equal({requests: 2, tokens: 6, estimated_cost_micros: 75, cost_kind: "actual"}, ask.call)
      ids << -1
      assert_equal({requests: 2, cost_kind: "unknown"}, ask.call)
    end
  end

  test "cloud learning keeps the cost of every admitted reservation in the run" do
    user = create(:onboarded_user, :with_managed_ai_consent)
    scope = Finance::LearningScope.for_user(user)
    scope.record!("decision_feedback")
    scope.update!(next_cloud_learning_due_at: 1.day.ago)
    run = Finance::LearningOrchestrator.claim(scope, source: "cloud", actor: nil, request_id: SecureRandom.uuid)
    request = Ai::Request.new(task: Ai::Tasks::CHAT, instructions: "Synthetic", messages: [{role: "user", content: "Synthetic"}], max_output_tokens: 16)
    with_managed do
      target = Ai::Router.first_allowed(user, request.task)
      Finance::LearningRun::Context.set(run: run) do
        [13, 17].each do |cost|
          event = Ai::UsageMeter.reserve!(user: user, target: target, request: request, adapter: target.adapter, stream: false)
          assert_nil run.reload.cost_micros
          response = Ai::Response.new(text: "ok", input_tokens: 2, output_tokens: 1, actual_cost_micros: cost)
          Ai::UsageMeter.finish!(user: user, reservation: event, target: target, duration_ms: 2, attempts: 1, response: response)
        end
      end
    end
    assert_equal 30, run.reload.cost_micros
    assert_equal "actual", run.statistics["cost_kind"]
    assert_equal 2, run.statistics.fetch("usage_event_ids").uniq.size
    assert_equal run.usage_event_id, run.statistics["usage_event_ids"].last
  end
end
