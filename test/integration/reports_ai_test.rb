require "test_helper"
require_relative "../support/billie_method_stub"

# Reports 2.0 natural language on the web: flag, CSRF/session, owner scope, AI unavailable, signals.
class ReportsAiTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar
  include BillieMethodStub

  DEFINITION = {"schema" => "billie-report/1", "title" => "Dining", "period" => {"preset" => "last_3_months"}, "comparison" => "none",
                "currency" => "base", "filters" => [], "blocks" => [{"id" => "s1", "type" => "section", "section" => "data_quality"}]}.freeze

  setup do
    @user = create(:onboarded_user)
    sign_in @user
    get "/app/reports"
  end

  test "resolve answers a template keyword at Level 0 and a novel request cleanly when AI is unavailable" do
    post "/app/reports/resolve", params: {text: "Merchant Analysis", locale: "en"}, as: :json
    assert_response :success
    assert_equal [0, "merchant_analysis"], [response.parsed_body["level"], response.parsed_body.dig("matched", "id")]
    stub_method(Ai::Router, :available?, false) do
      post "/app/reports/resolve", params: {text: "compare my weekend coffee habit with weekdays"}, as: :json
    end
    assert_response :success
    assert_equal [2, nil, "reports.resolve.ai_unavailable"], [response.parsed_body["level"], response.parsed_body["definition"], response.parsed_body.dig("explanation", "key")]
    post "/app/reports/resolve", params: {text: ""}, as: :json
    assert_response :unprocessable_entity
  end

  test "commentary is nil (not an error) when AI is unavailable" do
    stub_method(Ai::Router, :available?, false) do
      post "/app/reports/commentary", params: {definition: DEFINITION, result: {factsDigest: "a" * 64, blocks: {}}, locale: "en"}, as: :json
    end
    assert_response :success
    assert_nil response.parsed_body["commentary"]
  end

  test "commentary with a malformed definition or result answers the unavailable path, never a 500 (MOCKED AI)" do
    bodies = [
      {definition: "a string", result: {factsDigest: "a" * 64, blocks: {}}},
      {definition: DEFINITION, result: {factsDigest: "a" * 64, blocks: "a string"}},
      {definition: DEFINITION, result: {factsDigest: "a" * 64, blocks: {b1: {datasets: [1, 2]}, b2: "x"}}},
      {definition: DEFINITION, result: "a string"},
      {definition: [1], result: [1, 2]}
    ]
    complete = ->(**) { Struct.new(:response).new(Struct.new(:text) { def completed? = true }.new("MOCKED: steady.")) }
    stub_method(Ai::Router, :available?, true) do
      stub_method(Ai::Gateway, :complete, complete) do
        bodies.each do |body|
          post "/app/reports/commentary", params: body.merge(locale: "en"), as: :json
          assert_response :success
          commentary, reason = response.parsed_body.values_at("commentary", "reason")
          assert(commentary ? commentary["text"] == "MOCKED: steady." : reason == "invalid", "#{body.inspect} => #{response.parsed_body.inspect}")
        end
      end
    end
  end

  test "signals are recorded for the signed-in person only, and unknown or reserved signals are refused" do
    post "/app/reports/signals", params: {signal: "report_exported", detail: {format: "pdf", templateId: "general_financial_report"}}, as: :json
    assert_response :success
    assert_equal [["report_exported", false, "pdf"]], Finance::ReportSignal.for_user(@user).pluck(:signal, :explicit, :format)
    post "/app/reports/signals", params: {signal: "unsupported_request"}, as: :json
    assert_response :unprocessable_entity
    post "/app/reports/signals", params: {signal: "hack"}, as: :json
    assert_response :unprocessable_entity
  end

  test "an explicit thumbs-up on a repeated request creates a learned personal template" do
    2.times { post "/app/reports/signals", params: {signal: "feedback_positive", detail: {requestText: "dining last quarter", definition: DEFINITION}}, as: :json }
    assert_response :success
    learned = Finance::ReportDefinition.for_user(@user).find_by(origin: "learned")
    assert_equal learned.uuid, response.parsed_body["learned"]
  end

  test "every route is absent while the studio flag is off" do
    stub_method(Finance::Reports::Studio, :enabled?, false) do
      post "/app/reports/resolve", params: {text: "Merchant Analysis"}, as: :json
      assert_response :not_found
    end
  end
end
