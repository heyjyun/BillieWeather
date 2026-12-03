require "test_helper"
require_relative "../../support/billie_method_stub"
require_relative "../../support/managed_ai_helpers"

# The gateway's 15-second circuit is stored in Rails.cache (shared across instances in Production).
# The test environment uses :null_store, so these tests swap in a memory store to exercise the semantics
# any Production cache store must provide: read/write with expires_in, and a missing key reads as nil.
class Ai::GatewayCircuitTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  class Http
    attr_accessor :use_ssl, :open_timeout, :read_timeout, :write_timeout, :max_retries, :ipaddr
    attr_reader :requests

    def initialize(*responses)
      @responses = responses
      @requests = []
    end

    def request(request)
      @requests << request
      response = @responses.shift || raise("unexpected request")
      raise response if response.is_a?(Exception)
      yield response if block_given?
      response
    end
  end

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent)
    Finance::Profile.create!(user: @user, currency: "USD")
    @original_cache = Rails.cache
    Rails.cache = ActiveSupport::Cache::MemoryStore.new
  end

  teardown { Rails.cache = @original_cache }

  def response(klass, code, body)
    http_response = klass.new("1.1", code, "x")
    payload = JSON.generate(body)
    http_response.define_singleton_method(:body) { payload }
    http_response.define_singleton_method(:read_body) { |&block| block.call(payload) }
    http_response
  end

  def answer = response(Net::HTTPOK, "200", choices: [{message: {role: "assistant", content: "Synthetic answer."}, finish_reason: "stop"}],
    usage: {prompt_tokens: 7, completion_tokens: 3}, model: ManagedAiHelpers::MODELS["S3"])

  def request = Ai::Request.new(task: Ai::Tasks::CHAT, instructions: "Be brief.", messages: [{role: "user", content: "How am I doing?"}])

  test "evaluation ceiling admits a metered request and refuses the next before transport" do
    with_managed do
      trial = BillieCommand::Evals::ModelBudget.new(limit_micros: 1_000_000_000)
      stub_method(Net::HTTP, :new, Http.new(answer)) do
        Ai::Current.set(evaluation_budget: trial) { Ai::Gateway.complete(user: @user, request: request) }
      end
      assert_operator trial.reserved_micros, :>, 0
      budget = BillieCommand::Evals::ModelBudget.new(limit_micros: trial.reserved_micros)
      http = Http.new(answer)
      stub_method(Net::HTTP, :new, http) do
        Ai::Current.set(evaluation_budget: budget) do
          Ai::Gateway.complete(user: @user, request: request)
          assert_equal :limit_reached, assert_raises(Ai::Error) { Ai::Gateway.complete(user: @user, request: request) }.code
        end
      end
      assert_equal 1, http.requests.size
      assert_equal 1, budget.summary(@user, 0)[:usage_events]
    end
  end

  test "a timeout opens the circuit so the next request fails before any provider access, then it closes" do
    with_managed do
      failing = Http.new(Net::ReadTimeout.new("synthetic"))
      stub_method(Net::HTTP, :new, failing) do
        assert_equal :timeout, assert_raises(Ai::Error) { Ai::Gateway.complete(user: @user, request: request) }.code
      end
      assert_equal 1, failing.requests.size

      untouched = Http.new
      stub_method(Net::HTTP, :new, untouched) do
        assert_equal :unavailable, assert_raises(Ai::Error) { Ai::Gateway.complete(user: @user, request: request) }.code
      end
      assert_empty untouched.requests, "an open circuit must not contact the provider"

      travel 16.seconds do
        recovered = Http.new(answer)
        stub_method(Net::HTTP, :new, recovered) do
          assert_equal "Synthetic answer.", Ai::Gateway.complete(user: @user, request: request).text
        end
        assert_equal 1, recovered.requests.size
      end
    end
  end

  test "conversation can recover from S2 unavailability with a separately metered S3 call" do
    with_managed do
      conversation = request.with(task: Ai::Tasks::CONVERSATION)
      http = Http.new(Net::ReadTimeout.new("synthetic"), answer)
      result = stub_method(Net::HTTP, :new, http) { Ai::Gateway.complete(user: @user, request: conversation) }
      assert_equal "S3", result.target.tier
      assert_equal 2, result.usage_event_ids.size
      assert_equal %w[S2 S3].map { |tier| ManagedAiHelpers::MODELS[tier] }, http.requests.map { |r| JSON.parse(r.body)["model"] }
      pinned = Ai::LayerConfig.target("S2")
      stub_method(Net::HTTP, :new, Http.new) do
        assert_equal :unavailable, assert_raises(Ai::Error) { Ai::Gateway.complete(user: @user, request: conversation, target: pinned) }.code
      end
    end
  end

  test "conversation does not spend a second tier after a quota refusal" do
    with_managed do
      http = Http.new(response(Net::HTTPTooManyRequests, "429", {error: {message: "synthetic quota"}}))
      stub_method(Net::HTTP, :new, http) do
        assert_raises(Ai::Error) { Ai::Gateway.complete(user: @user, request: request.with(task: Ai::Tasks::CONVERSATION)) }
      end
      assert_equal 1, http.requests.size
    end
  end

  test "authentication and policy failures never open the circuit" do
    with_managed do
      denied = Http.new(response(Net::HTTPUnauthorized, "401", {error: {message: "synthetic"}}))
      stub_method(Net::HTTP, :new, denied) { assert_raises(Ai::Error) { Ai::Gateway.complete(user: @user, request: request) } }

      next_call = Http.new(answer)
      stub_method(Net::HTTP, :new, next_call) do
        assert_equal "Synthetic answer.", Ai::Gateway.complete(user: @user, request: request).text
      end
      assert_equal 1, next_call.requests.size
    end
  end

  test "the circuit is scoped to the configured revision, so a rotated key is tried immediately" do
    with_managed do
      stub_method(Net::HTTP, :new, Http.new(Net::ReadTimeout.new("synthetic"))) do
        assert_raises(Ai::Error) { Ai::Gateway.complete(user: @user, request: request) }
      end
      with_managed_env("BILLIE_TEST_BAIE_S3_GEMINI_API_KEY" => "synthetic-rotated-S3") do
        rotated = Http.new(answer)
        stub_method(Net::HTTP, :new, rotated) do
          assert_equal "Synthetic answer.", Ai::Gateway.complete(user: @user, request: request).text
        end
        assert_equal ["Bearer synthetic-rotated-S3"], rotated.requests.map { |r| r["Authorization"] }
      end
    end
  end
end
