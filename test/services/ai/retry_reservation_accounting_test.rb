require "test_helper"
require "support/managed_ai_helpers"

class Ai::RetryReservationAccountingTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  class RetryHttp
    attr_accessor :use_ssl, :open_timeout, :read_timeout, :write_timeout, :max_retries, :ipaddr
    attr_reader :reservation_ids

    def initialize(user, model)
      @user = user
      @model = model
      @reservation_ids = []
    end

    def request(_request)
      @reservation_ids << @user.ai_usage_events.where(status: "reserved").sole.id
      response, body = case @reservation_ids.size
      when 1 then [Net::HTTPServiceUnavailable.new("1.1", "503", "Busy"), "{}"]
      when 2
        [Net::HTTPOK.new("1.1", "200", "OK"), JSON.generate(model: @model, usage: {prompt_tokens: 7, completion_tokens: 3},
          choices: [{message: {role: "assistant", content: "Complete"}, finish_reason: "stop"}])]
      else raise "unexpected transport attempt"
      end
      response.define_singleton_method(:read_body) { |&reader| reader.call(body) }
      response.define_singleton_method(:body) { body }
      yield response
      response
    end
  end

  test "the full retry allowance is required before HTTP and one reservation covers a 503 followed by success" do
    user = create(:onboarded_user, :with_managed_ai_consent, email: "retry-#{SecureRandom.uuid}@example.com")
    request = Ai::Request.new(task: Ai::Tasks::CHAT, instructions: "Be brief.", messages: [{role: "user", content: "Synthetic query"}], max_output_tokens: 64)
    with_managed do
      target = Ai::Router.first_allowed(user, request.task)
      # Managed bindings currently disable internal retries. Exercise the adapter's
      # supported retry setting without changing any deployment or provider configuration.
      adapter = Ai::Adapters::OpenaiChat.new(provider: target.processor, base_url: "https://synthetic.invalid", api_key: "synthetic",
        model: target.model, retries: 1)
      http = RetryHttp.new(user, target.model)
      input, output = adapter.estimated_tokens(request.with(model: target.model), stream: false)
      cost = Ai::ModelPrice.cost_micros(provider: target.processor, model: target.model, input_tokens: input, output_tokens: output)
      assert_operator cost, :>, 0
      incomplete = BillieCommand::Evals::ModelBudget.new(limit_micros: cost)
      full = BillieCommand::Evals::ModelBudget.new(limit_micros: 2 * cost)
      complete = ->(budget) {
        Ai::Current.set(evaluation_budget: budget) { Ai::Gateway.complete(user: user, request: request, target: target) }
      }
      stub_method(Ai::LayerConfig, :adapter, adapter) do
        stub_method(Net::HTTP, :new, http) do
          assert_equal :limit_reached, assert_raises(Ai::Error) { complete.call(incomplete) }.code
          assert_empty http.reservation_ids
          assert_empty incomplete.event_ids
          assert_equal "Complete", complete.call(full).text
          assert_equal :limit_reached, assert_raises(Ai::Error) { complete.call(full) }.code
        end
      end

      event = user.ai_usage_events.find(full.event_ids.sole)
      assert_equal [event.id, event.id], http.reservation_ids
      assert_equal ["ok", 2, 7, 3, 2 * cost, 2 * cost], event.values_at(:status, :provider_attempts, :input_tokens, :output_tokens, :estimated_cost_micros, :accounted_cost_micros)
      assert_equal({"blocked" => 2, "ok" => 1}, user.ai_usage_events.group(:status).count)
      assert_equal({usage_events: 1, provider_attempts: 2, cost_micros: 2 * cost, cost_kind: "estimated"}, full.summary(user, 0))
    end
  end
end
