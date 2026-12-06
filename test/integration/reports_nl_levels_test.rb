require "test_helper"
require_relative "../support/billie_method_stub"

# Reports 2.0 natural language end to end on the server side of packages/reporting/fixtures/nl/levels.json:
# every request the client could not compose (clientLevel 2) goes through the real web endpoint with a MOCKED
# BAIE gateway (no provider is contacted); the response must match the fixture and validate. The Vitest twin
# (packages/reporting/test/studio/nl-levels.test.ts) checks the client levels and that the same definition
# validates in TypeScript and is editable with refine.ts.
class ReportsNlLevelsTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar
  include BillieMethodStub

  FIXTURE = JSON.parse(Rails.root.join("packages/reporting/fixtures/nl/levels.json").read)
  FakeResponse = Struct.new(:text) { def completed? = true }
  FakeExecution = Struct.new(:response)

  PASSWORD = "a-long-test-password-1"

  setup do
    @user = create(:onboarded_user, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
    sign_in @user
    get "/app/reports"
  end

  def post_with_plan(path, text, plan, headers: {})
    calls = []
    complete = ->(user:, request:) {
      calls << [user.id, request]
      FakeExecution.new(FakeResponse.new(plan.to_json))
    }
    stub_method(Ai::Router, :available?, true) do
      stub_method(Ai::Gateway, :complete, complete) { post path, params: {text: text, locale: "en"}, as: :json, headers: headers }
    end
    calls
  end

  FIXTURE.fetch("cases").select { |c| c["clientLevel"] == 2 }.each do |c|
    test "client Level 2 → server: #{c["text"]}" do
      calls = post_with_plan("/app/reports/resolve", c["text"], c["plan"])
      assert_response :success
      body = response.parsed_body
      assert_equal c.dig("server", "level"), body["level"]
      assert_equal c.dig("server", "explanation"), body["explanation"]
      assert_equal [@user.id], calls.map(&:first), "the gateway is called once, for the signed-in person"
      assert_equal [{role: "user", content: c["text"]}], calls.sole.last.messages
      if c.dig("server", "definition")
        assert_equal c.dig("server", "definition"), body["definition"]
        assert Finance::Reports::DefinitionValidator.call(body["definition"]).ok?
      else
        assert_nil body["definition"]
      end
    end
  end

  test "the desktop endpoint returns the same Level 2 definition" do
    c = FIXTURE.fetch("cases").find { |x| x.dig("server", "level") == 2 }
    post_with_plan("/app/reports/resolve", c["text"], c["plan"])
    web = response.parsed_body
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    headers = {"Authorization" => "Bearer #{response.parsed_body.fetch("token")}", "X-Billie-Platform" => "macos"}
    post_with_plan("/api/client/v1/reports/resolve", c["text"], c["plan"], headers: headers)
    assert_response :success
    assert_equal web, response.parsed_body
  end
end
