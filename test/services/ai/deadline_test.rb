require "test_helper"
require_relative "../../support/billie_method_stub"
require_relative "../../support/managed_ai_helpers"

# One wall-clock budget across agent rounds, retries and fallback (Ai::Deadline, WS09). Every provider here is MOCKED:
# either Ai::Gateway.complete is stubbed or the HTTP transport is a fixture; time is a fake monotonic clock.
class Ai::DeadlineTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  class OkHttp
    attr_accessor :use_ssl, :open_timeout, :read_timeout, :write_timeout, :max_retries, :ipaddr
    attr_reader :requests

    def initialize = @requests = 0

    def request(_request)
      @requests += 1
      raise Net::ReadTimeout, "synthetic"
    end
  end

  class FakeTools
    attr_reader :calls

    def initialize = @calls = 0
    def definitions = [{name: "billie_probe", description: "MOCKED read", parameters: {type: "object", properties: {}, additionalProperties: false}}]
    def initial_read_tool = nil
    def proposals = []
    def sources = []
    def monthly_summary = nil

    def call(_name, _arguments)
      @calls += 1
      {status: "succeeded", data: {total: "12.00"}}
    end
  end

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent)
    Finance::Profile.create!(user: @user, currency: "USD")
    @now = 1000.0
    @original_cache = Rails.cache
    Rails.cache = ActiveSupport::Cache::MemoryStore.new
  end

  teardown { Rails.cache = @original_cache }

  def with_clock(&block) = stub_method(Ai::Deadline, :clock, -> { @now }, &block)

  test "a budget counts down on the monotonic clock, clamps call timeouts and refuses a call it cannot fit" do
    with_clock do
      assert_nil Ai::Deadline.current
      assert_equal 45, Ai::Deadline.clamp(45), "no budget: the call keeps its own timeout"
      Ai::Deadline.with(60) do |deadline|
        assert_equal 45, Ai::Deadline.clamp(45)
        @now += 40
        assert_equal 20, deadline.remaining
        assert_equal 20, Ai::Deadline.clamp(45)
        # A nested budget can shorten the outer one, never extend it.
        Ai::Deadline.with(300) { assert_equal 20, Ai::Deadline.remaining }
        Ai::Deadline.with(5) { assert_equal 5, Ai::Deadline.clamp(45) }
        assert_equal 20, Ai::Deadline.remaining, "the outer budget is restored"
        @now += 19
        assert_equal :timeout, assert_raises(Ai::Error) { Ai::Deadline.clamp(45) }.code, "1 s left is not enough to start a call"
        @now += 5
        assert deadline.expired?
        assert_equal :timeout, assert_raises(Ai::Error) { Ai::Deadline.check! }.code
      end
      assert_nil Ai::Deadline.current
    end
  end

  test "the gateway does not send a request once the budget is spent, and records the refusal without a charge" do
    with_managed do
      http = OkHttp.new
      request = Ai::Request.new(task: Ai::Tasks::CHAT, instructions: "Be brief.", messages: [{role: "user", content: "Hi"}])
      error = with_clock do
        Ai::Deadline.with(30) do
          @now += 29
          stub_method(Net::HTTP, :new, http) { assert_raises(Ai::Error) { Ai::Gateway.complete(user: @user, request: request) } }
        end
      end
      assert_equal :timeout, error.code
      assert_equal 0, http.requests, "nothing reached the provider"
      events = @user.ai_usage_events.order(:id).to_a
      assert_equal [["blocked", "timeout", 0]], events.map { |e| [e.status, e.error_code, e.provider_attempts] }
      assert_equal 0, events.sum { |e| e.cost_micros.to_i }
    end
  end

  test "a provider call's timeout is cut to what the budget has left" do
    with_managed do
      seen = []
      http = OkHttp.new
      http.define_singleton_method(:read_timeout=) { |value| seen << value }
      request = Ai::Request.new(task: Ai::Tasks::CHAT, instructions: "Be brief.", messages: [{role: "user", content: "Hi"}], timeout: 45)
      with_clock do
        Ai::Deadline.with(30) do
          @now += 18
          stub_method(Net::HTTP, :new, http) { assert_raises(Ai::Error) { Ai::Gateway.complete(user: @user, request: request) } }
        end
      end
      assert seen.any?, "the MOCKED transport was configured"
      assert seen.all? { |value| value <= 12 }, seen.inspect
      assert_equal 0, @user.ai_usage_events.where(status: "reserved").count, "every attempt ended in a settled usage event"
    end
  end

  # A MOCKED transport that takes as long as its read timeout and then times out.
  def slow_http
    clock = self
    OkHttp.new.tap do |http|
      http.define_singleton_method(:request) do |_request|
        @requests += 1
        clock.instance_variable_set(:@now, clock.instance_variable_get(:@now) + read_timeout.to_f)
        raise Net::ReadTimeout, "synthetic"
      end
    end
  end

  def circuit_keys = Rails.cache.instance_variable_get(:@data).keys.grep(/\Aai\/circuit\//)

  test "a timeout the budget caused does not open the provider circuit for everyone else" do
    with_managed do
      request = Ai::Request.new(task: Ai::Tasks::CHAT, instructions: "Be brief.", messages: [{role: "user", content: "Hi"}], timeout: 45)
      error = with_clock do
        Ai::Deadline.with(30) do
          @now += 18 # 12 s left: the call is cut to 12 s and the MOCKED provider uses all of it
          stub_method(Net::HTTP, :new, slow_http) { assert_raises(Ai::Error) { Ai::Gateway.complete(user: @user, request: request) } }
        end
      end
      assert_equal :timeout, error.code
      assert_empty circuit_keys, "the budget ran out, not the provider"
      # A provider that times out on its own (the budget still has time) does open the circuit, as before.
      with_clock do
        Ai::Deadline.with(90) do
          stub_method(Net::HTTP, :new, slow_http) { assert_raises(Ai::Error) { Ai::Gateway.complete(user: @user, request: request) } }
        end
      end
      refute_empty circuit_keys
    end
  end

  # The agent loop: each MOCKED round "takes" 35 s. Without a budget this conversation used all four rounds (140 s and
  # more with retries); with it the third round is the answer round and nothing runs past the budget.
  def run_agent(round_seconds:, rounds: [])
    tools = FakeTools.new
    target = Ai::Router::Target.new(processor: "gemini", model: "mock", tier: "S3")
    fake = ->(user:, request:, **) {
      rounds << {tools: request.tools.size, remaining: Ai::Deadline.remaining}
      @now += round_seconds
      response = if request.tools.any?
        Ai::Response.new(tool_calls: [{id: "call-#{rounds.size}", name: "billie_probe", arguments: {}}], model: "mock")
      else
        Ai::Response.new(text: "MOCKED: you spent 12.00.", model: "mock")
      end
      Ai::Gateway::Result.new(response: response, target: target, usage_event_ids: [])
    }
    result = error = nil
    with_clock do
      stub_method(Ai::Gateway, :complete, fake) do
        result = Ai::Agent.new(user: @user, tools: tools, messages: [{role: "user", content: "How much did I spend?"}]).run
      rescue Ai::Error => raised
        error = raised
      end
    end
    [result, error, tools]
  end

  test "an agent conversation stays inside one wall-clock budget: slow rounds end in the answer round early" do
    rounds = []
    result, error, tools = run_agent(round_seconds: 35, rounds: rounds)
    assert_nil error
    assert_includes result.text, "12.00"
    assert_equal [1, 1, 0], rounds.map { |round| round[:tools] }, "the third round offers no tools: the budget has under #{Ai::Agent::FINAL_ROUND_RESERVE} s left"
    assert_equal 2, tools.calls
    assert_equal [90, 55, 20], rounds.map { |round| round[:remaining].round }
    assert_nil Ai::Deadline.current, "the budget ends with the conversation"
  end

  test "an agent conversation that has spent its budget stops instead of starting another round or tool" do
    rounds = []
    result, error, tools = run_agent(round_seconds: 95, rounds: rounds)
    assert_nil result
    assert_equal :timeout, error&.code
    assert_equal 1, rounds.size, "no second provider round"
    assert_equal 0, tools.calls, "no tool starts after the budget is spent"
  end

  test "fast rounds are unaffected: all tool rounds and the final answer run as before" do
    rounds = []
    result, error, = run_agent(round_seconds: 3, rounds: rounds)
    assert_nil error
    assert_equal [1, 1, 1, 0], rounds.map { |round| round[:tools] }
    assert result.text.present?
  end
end
