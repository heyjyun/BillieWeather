require "test_helper"
require_relative "../../support/billie_method_stub"
require_relative "../../support/managed_ai_helpers"

class BillieCommandEvalInterpreterRepairBudgetTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  # Only the HTTP transport is replaced. The real adapter builds its request
  # and the normal gateway, policy and usage meter run for every completion.
  class SyntheticHttp
    attr_accessor :use_ssl, :open_timeout, :read_timeout, :write_timeout, :max_retries, :ipaddr
    attr_reader :requests

    def initialize(*contents)
      @contents = contents
      @requests = []
    end

    def request(request)
      @requests << request
      text = @contents.shift || raise("unexpected provider request")
      body = JSON.generate(model: ManagedAiHelpers::MODELS.fetch("S2"), usage: {prompt_tokens: 7, completion_tokens: 3},
        choices: [{message: {role: "assistant", content: text}, finish_reason: "stop"}])
      response = Net::HTTPOK.new("1.1", "200", "OK")
      response.define_singleton_method(:body) { body }
      response.define_singleton_method(:read_body) { |&reader| reader.call(body) }
      yield response if block_given?
      response
    end
  end

  test "uncached evaluation accounts for a malformed first reply and refuses repair before transport" do
    user = create(:onboarded_user, :with_managed_ai_consent)
    Finance::Profile.create!(user: user, currency: "USD")
    context = BillieCommand::Evals::FixtureContext.context(locale: "en")
    interpreter = BillieCommand::SystemTwo::Interpreter.new(user: user, context: context)
    input = "Synthetic comparison request"
    plan = ->(reason) { JSON.generate(kind: "unsupported", steps: [], question: "", reason: reason) }
    http = SyntheticHttp.new(plan.call("warm-cache"), "malformed", plan.call("independent-run"))
    original_cache = Rails.cache
    Rails.cache = ActiveSupport::Cache::MemoryStore.new
    begin
      with_managed do
        stub_method(Net::HTTP, :new, http) do
          warm = BillieCommand::Evals::ModelBudget.new(limit_micros: 1_000_000)
          cached_plan = Ai::Current.set(evaluation_budget: warm) { interpreter.interpret(input).plan }
          assert_predicate interpreter.interpret(input), :cached
          assert_equal 1, http.requests.size
          assert_operator warm.reserved_micros, :>, 0

          budget = BillieCommand::Evals::ModelBudget.new(limit_micros: warm.reserved_micros)
          error = assert_raises(Ai::Error) do
            Ai::Current.set(evaluation_budget: budget) { interpreter.interpret(input, cache: false) }
          end
          assert_equal :limit_reached, error.code
          assert_equal 2, http.requests.size, "the rejected repair never reached the transport"
          summary = budget.summary(user, 0)
          assert_equal 1, summary.fetch(:provider_attempts)
          assert_equal 1, summary.fetch(:usage_events)
          assert_operator summary.fetch(:cost_micros), :>, 0
          assert_equal "ok", user.ai_usage_events.find(budget.event_ids.sole).status

          fresh = interpreter.interpret(input, cache: false)
          refute_predicate fresh, :cached
          refute_equal cached_plan, fresh.plan
          normal = interpreter.interpret(input)
          assert_predicate normal, :cached
          assert_equal cached_plan, normal.plan
          assert_equal 3, http.requests.size
        end
      end
    ensure
      Rails.cache = original_cache
    end
  end
end
