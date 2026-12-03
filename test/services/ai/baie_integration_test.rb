require "test_helper"
require "rake"
require_relative "../../support/managed_ai_helpers"

# BAIE S1/S2/S3 contract checks with synthetic data and an in-process HTTP double (mocked; no provider is contacted).
class Ai::BaieIntegrationTest < ActiveSupport::TestCase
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
      yield response if block_given?
      response
    end
  end

  # Define the task once, whatever loaded the module first (test order must not matter).
  Rails.application.load_tasks unless Rake::Task.task_defined?("ai:development_baie_prices")

  setup do
    @adapter = Ai::Adapters::GeminiDecision.new(provider: "gemini_decisions", model: "gemini-decision-1",
      api_key: "synthetic-s1-key", base_url: "https://generativelanguage.googleapis.com/v1beta", retries: 0)
    @request = Ai::Request.new(task: Ai::Tasks::CATEGORIZE, messages: [{role: "user", content: {
      categories: %w[Shopping Groceries Uncategorized],
      items: [{key: "a", text: "SYNTHETIC SHOP", direction: "out"}, {key: "b", text: "SYNTHETIC GROCER", direction: "out"}]
    }.to_json}])
  end

  def http_response(klass, code, body)
    response = klass.new("1.1", code, "x")
    payload = body.is_a?(String) ? body : JSON.generate(body)
    response.define_singleton_method(:body) { payload }
    response.define_singleton_method(:read_body) { |&block| block.call(payload) }
    response
  end

  def answers(a, b, usage: {"total_input_tokens" => 321, "total_output_tokens" => 0})
    {"answers" => {"m0" => a, "m1" => b}, "usage" => usage}
  end

  def choice(option, confidence) = {"type" => "choice", "choice" => option, "confidence" => confidence}

  def call(*responses)
    http = Http.new(*responses)
    result = stub_method(Net::HTTP, :new, http) { @adapter.complete(@request) }
    [result, http]
  end

  test "the configured Gemini chat interface admits text streams and refuses tool streams" do
    chat = Ai::Managed.provider("gemini")
    request = Ai::Request.new(task: Ai::Tasks::CHAT, messages: [])
    assert chat.supports_request?(request, stream: true, require_tools: false)
    with_tools = request.with(tools: [{name: "billie_budgets"}])
    assert chat.supports_request?(with_tools, stream: false, require_tools: true)
    refute chat.supports_request?(with_tools, stream: true, require_tools: true)
    refute Ai::Managed.provider("gemini_decisions").supports_request?(request, stream: false, require_tools: false)
  end

  test "S1 posts to the Decisions API with only the Google key header and applies answers at or above 0.95" do
    result, http = call(http_response(Net::HTTPOK, "200", answers(choice("c0", 0.95), choice("c1", 0.5))))
    sent = http.requests.sole
    assert_equal "/v1beta/decisions", sent.path
    assert_equal "synthetic-s1-key", sent["x-goog-api-key"]
    assert_nil sent["Authorization"]
    assert_equal "gemini-decision-1", JSON.parse(sent.body)["model"]
    assert_equal [{"key" => "a", "category" => "Shopping"}], result.json["assignments"], "0.5 is below the threshold"
    assert_empty result.json["proposals"], "S1 never proposes rules"
    assert_in_delta 0.725, result.decision_confidence, 1e-9, "mean over every answer, applied or not"
    assert_equal [321, 0], [result.input_tokens, result.output_tokens]
  end

  test "provider errors map to explicit codes and are never retried with retries disabled" do
    {["400", Net::HTTPBadRequest, '{"error":{"code":"safety","message":"blocked"}}'] => :failed,
     ["401", Net::HTTPUnauthorized, "{}"] => :auth_failed,
     ["403", Net::HTTPForbidden, "{}"] => :auth_failed,
     ["404", Net::HTTPNotFound, "{}"] => :unavailable,
     ["429", Net::HTTPTooManyRequests, "{}"] => :rate_limited,
     ["429", Net::HTTPTooManyRequests, '{"error":{"code":"insufficient_quota"}}'] => :quota,
     ["500", Net::HTTPInternalServerError, "{}"] => :unavailable,
     ["503", Net::HTTPServiceUnavailable, "{}"] => :unavailable}.each do |(code, klass, body), expected|
      http = Http.new(http_response(klass, code, body))
      error = stub_method(Net::HTTP, :new, http) { assert_raises(Ai::Error) { @adapter.complete(@request) } }
      assert_equal expected, error.code, "HTTP #{code}"
      assert_equal 1, http.requests.size
      refute_includes error.message, "synthetic-s1-key"
    end
  end

  test "malformed answers and choices that were not offered are invalid results" do
    [
      "not json",
      {"answers" => []},
      {"usage" => {}},
      {"answers" => {"m0" => choice("c0", 0.99)}},
      {"answers" => {"m0" => choice("c0", 0.99), "m1" => choice("c1", 0.99), "m2" => choice("c0", 0.99)}},
      answers(choice("c0", 0.99), choice("c9", 0.99)),
      answers(choice("c0", 0.99), choice("Shopping", 0.99)),
      answers(choice("c0", 1.5), choice("c1", 0.99)),
      answers(choice("c0", "0.99"), choice("c1", 0.99)),
      answers(choice("c0", 0.99), {"type" => "text", "text" => "Shopping"})
    ].each do |body|
      error = assert_raises(Ai::Error) { call(http_response(Net::HTTPOK, "200", body)) }
      assert_equal :invalid_result, error.code, body.inspect
    end
  end

  test "S1 refuses streams, tools and non-categorization tasks before any request" do
    assert_equal :unsupported, assert_raises(Ai::Error) { @adapter.send(:build, @request, stream: true) }.code
    insights = Ai::Request.new(task: Ai::Tasks::INSIGHTS, messages: @request.messages)
    assert_equal :unsupported, assert_raises(Ai::Error) { @adapter.send(:build, insights, stream: false) }.code
  end

  test "managed budgets: zero limits mean no limit, positive limits apply, an unknown price is tracked unless blocking is configured" do
    events = Ai::UsageEvent.where("1 = 0")
    proposed = {tokens: 10, cost_micros: 5}
    assert_nothing_raised do
      Ai::CredentialRegistry.check_budget!(events, {"monthly_requests" => 1, "monthly_tokens" => 10, "monthly_cost_micros" => 5}, proposed)
      Ai::CredentialRegistry.check_budget!(events, {"monthly_requests" => 0, "monthly_tokens" => 0, "monthly_cost_micros" => 0}, proposed)
      Ai::CredentialRegistry.check_budget!(events, {"monthly_cost_micros" => 1_000_000}, {tokens: 10, cost_micros: nil})
    end
    {{"monthly_tokens" => 9} => :limit_reached, {"monthly_cost_micros" => 4} => :limit_reached}.each do |limits, expected|
      assert_equal expected, assert_raises(Ai::Error) { Ai::CredentialRegistry.check_budget!(events, limits, proposed) }.code, limits.inspect
    end
    previous = ENV["BILLIE_AI_BLOCK_UNPRICED"]
    ENV["BILLIE_AI_BLOCK_UNPRICED"] = "1"
    error = assert_raises(Ai::Error) do
      Ai::CredentialRegistry.check_budget!(events, {"monthly_cost_micros" => 1_000_000}, {tokens: 10, cost_micros: nil})
    end
    assert_equal :blocked_by_policy, error.code
  ensure
    ENV["BILLIE_AI_BLOCK_UNPRICED"] = previous
  end

  test "a registry fingerprint mismatch drops that tier's key and a key cannot serve two tiers" do
    env = Ai::LayerConfig.environment
    s1 = {"secret" => "synthetic-s1-key"}
    s2 = {"secret" => "synthetic-s2-key"}
    binding = ->(key) { {"sha256" => Digest::SHA256.hexdigest("BAIE:#{env}:#{key}"), "generation" => SecureRandom.uuid} }
    manifest = {"environment" => env, "bindings" => {"S1" => binding.call("synthetic-s1-key"), "S2" => binding.call("other-key")}}
    assert Ai::LayerConfig.send(:attest!, {"S1" => s1, "S2" => s2}, manifest)
    assert_equal "synthetic-s1-key", s1["secret"]
    assert_nil s2["secret"], "a key whose fingerprint does not match is removed"
    shared = {"environment" => env, "bindings" => {"S1" => binding.call("k"), "S2" => binding.call("k")}}
    refute Ai::LayerConfig.send(:attest!, {"S1" => {"secret" => "k"}}, shared), "two tiers cannot share one fingerprint"
    rows = {"S1" => {"secret" => "same"}, "S2" => {"secret" => "same"}, "S3" => {"secret" => "s3"}}
    refute Ai::LayerConfig.distinct?(rows, "S1")
    assert Ai::LayerConfig.distinct?(rows, "S3")
  end

  test "S1 has no fallback: without its own slot, categorization never reaches S2 or S3" do
    with_managed(s1: nil) do
      assert_empty Ai::Router.candidates(nil, Ai::Tasks::CATEGORIZE)
      assert_equal %w[S2], Ai::Router.candidates(nil, Ai::Tasks::INSIGHTS).map(&:tier)
    end
    with_managed do
      assert_equal [%w[S1 gemini_decisions]], Ai::Router.candidates(nil, Ai::Tasks::CATEGORIZE).map { |t| [t.tier, t.processor] }
    end
  end

  test "prepared BAIE prices are per-token rows, idempotent, and cost S1 input only" do
    first = BaiePrices.apply!
    assert_equal %w[created], first.map(&:last).uniq
    assert_equal %w[unchanged], BaiePrices.apply!.map(&:last).uniq
    price = Ai::ModelPrice.find_by!(provider: "gemini_decisions", model: "gemini-decision-1")
    assert_equal [100_000, 0, nil], [price.input_micros_per_mtok, price.output_micros_per_mtok, price.billing_unit]
    assert_equal 33, Ai::ModelPrice.cost_micros(provider: "gemini_decisions", model: "gemini-decision-1", input_tokens: 321, output_tokens: 0)
    assert_equal 1750, Ai::ModelPrice.cost_micros(provider: "gemini", model: "gemini-3.1-flash-lite", input_tokens: 1000, output_tokens: 1000)
    refute Ai::LayerConfig.metadata("S1")["enabled"], "prices never enable a layer"
  end

  test "the price task refuses any database other than the pinned Development branch" do
    Rake::Task.define_task(:environment) unless Rake::Task.task_defined?(:environment)
    task = Rake::Task["ai:development_baie_prices"]
    task.reenable
    assert_raises(SystemExit) { capture_io { task.invoke } }
    assert_equal 0, Ai::ModelPrice.where(provider: "gemini_decisions", model: "gemini-decision-1").count
  end
end
