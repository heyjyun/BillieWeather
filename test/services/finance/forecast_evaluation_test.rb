require "test_helper"
require_relative "../../support/managed_ai_helpers"

class Finance::ForecastEvaluationTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  test "held-out monthly baseline metrics reproduce from the immutable synthetic observations" do
    fixture = Finance::ForecastEvaluation.fixture
    rows = fixture.fetch("months")
    rows.each_cons(2) { |prior, later| assert_equal prior["actual"], later["baseline"] }
    errors = rows.map { |r| r["baseline"] - r["actual"] }
    assert_equal({"mae_minor" => errors.sum(&:abs) / rows.length, "bias_minor" => errors.sum / rows.length,
      "observations" => rows.length}, fixture.fetch("metrics"))
    user = create(:onboarded_user, :with_managed_ai_consent)
    with_managed do
      response = ->(user:, request:, target:) {
        assert target.managed?
        assert_equal "S3", target.tier
        assert_equal fixture, JSON.parse(request.messages.sole[:content])
        Struct.new(:response).new(Ai::Response.new(text: {"method" => "review_baseline", "signal" => "underforecast"}.to_json))
      }
      stub_method(Ai::Gateway, :complete, response) { assert_equal "underforecast", Finance::ForecastEvaluation.run(user)["signal"] }
      invalid = Struct.new(:response).new(Ai::Response.new(text: '{"command":"unrecognized"}'))
      stub_method(Ai::Gateway, :complete, invalid) { assert_raises(Ai::Error) { Finance::ForecastEvaluation.run(user) } }
    end
  end
end
