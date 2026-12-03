require "test_helper"
require "support/managed_ai_helpers"

class Ai::StreamCancellationAccountingTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  class SyntheticStream
    attr_accessor :use_ssl, :open_timeout, :read_timeout, :write_timeout, :max_retries, :ipaddr
    attr_reader :calls

    def initialize
      @calls = 0
    end

    def request(_request)
      @calls += 1
      raise "unexpected second transport" if @calls > 1
      response = Net::HTTPOK.new("1.1", "200", "OK")
      # TCP can coalesce several complete SSE events into one read_body chunk.
      payload = %w[first second].map { |part| "data: #{JSON.generate(choices: [{delta: {content: part}}])}\n\n" }.join + "data: [DONE]\n\n"
      response.define_singleton_method(:read_body) { |&reader| reader.call(payload) }
      yield response
      response
    end
  end

  test "gateway timing measures delivered text and end-to-end time without publishing request contents" do
    user = create(:onboarded_user, :with_managed_ai_consent)
    request = Ai::Request.new(task: Ai::Tasks::CHAT, messages: [{role: "user", content: "Synthetic stream"}], max_output_tokens: 64)
    timings = []
    capture = ->(event) { timings << event.payload }
    ActiveSupport::Notifications.subscribed(capture, "ai.gateway_timing") do
      with_managed do
        stub_method(Net::HTTP, :new, SyntheticStream.new) do
          Ai::Gateway.complete(user: user, request: request) { |_text| }
        end
      end
      sensitive = request.with(messages: [{role: "user", content: "secret: synthetic-fixture"}])
      assert_equal :sensitive_content, assert_raises(Ai::Error) { Ai::Gateway.complete(user: user, request: sensitive) }.code
    end
    streamed, refused = timings
    assert_equal 2, timings.size
    assert_equal %i[completed duration_ms first_text_delta_ms streamed], streamed.keys.sort
    assert_equal [true, true], streamed.values_at(:streamed, :completed)
    assert_operator streamed[:first_text_delta_ms], :>=, 0
    assert_operator streamed[:duration_ms], :>=, streamed[:first_text_delta_ms]
    assert_equal [false, false, nil], refused.values_at(:streamed, :completed, :first_text_delta_ms)
  end

  test "cancelling after the first delta stops the stream and settles one attempted transport at its estimate" do
    user = create(:onboarded_user, :with_managed_ai_consent, email: "stream-cancel-#{SecureRandom.uuid}@example.com")
    request = Ai::Request.new(task: Ai::Tasks::CHAT, instructions: "Be brief.", messages: [{role: "user", content: "Synthetic stream"}], max_output_tokens: 64)
    cancel = Struct.new(:cancelled?).new(false)
    http = SyntheticStream.new
    emitted = []
    with_managed do
      target = Ai::Router.first_allowed(user, request.task)
      input, output = target.adapter.estimated_tokens(request.with(model: target.model), stream: true)
      estimate = Ai::ModelPrice.cost_micros(provider: target.processor, model: target.model, input_tokens: input, output_tokens: output)
      assert_operator estimate, :>, 0
      budget = BillieCommand::Evals::ModelBudget.new(limit_micros: estimate)
      error = assert_raises(Ai::Error) do
        Ai::Current.set(evaluation_budget: budget) do
          stub_method(Net::HTTP, :new, http) do
            Ai::Gateway.complete(user: user, request: request, cancel: cancel) do |delta|
              emitted << delta
              cancel[0] = true
            end
          end
        end
      end
      assert_equal :cancelled, error.code
      assert_equal ["first"], emitted
      assert_equal 1, http.calls
      event = user.ai_usage_events.sole
      assert_equal [event.id], budget.event_ids
      assert_equal ["error", "cancelled", 1, false, estimate, estimate],
        event.values_at(:status, :error_code, :provider_attempts, :usage_reported, :estimated_cost_micros, :accounted_cost_micros)
      assert_nil event.actual_cost_micros
      assert_nil event.reserved_until
      assert_equal({usage_events: 1, provider_attempts: 1, cost_micros: estimate, cost_kind: "estimated"}, budget.summary(user, 0))
    end
  end
end
