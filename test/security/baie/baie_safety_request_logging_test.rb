require "test_helper"

# Finding F-2 of docs/security/BAIE_SECURITY_REVIEW_2026-12-03.md: the Billie Command endpoints read JSON bodies, which
# Rails also parses for the "Parameters:" request log line. The typed sentence ("input"), clarification answers and
# preview edits describe a person's finances and must be filtered like Ask Billie questions already are.
class BaieSafetyRequestLoggingTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  SECRET = "spent 41.37 at Pinecrest Pharmacy on my Sapphire card"

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    sign_in @user
  end

  def captured_log
    io = StringIO.new
    previous = ActionController::Base.logger
    ActionController::Base.logger = ActiveSupport::Logger.new(io).tap { |logger| logger.level = :info }
    yield
    io.string
  ensure
    ActionController::Base.logger = previous
  end

  test "the command sentence, clarification answers and preview edits are filtered from request logs" do
    log = captured_log do
      post finance_billie_command_interpret_path, params: {request_id: SecureRandom.uuid, schema_version: "1.0", input: SECRET, locale: "en", client: "web"}.to_json,
        headers: {"Content-Type" => "application/json"}
      assert_equal "[FILTERED]", request.filtered_parameters["input"]
      post finance_billie_command_clarify_path(SecureRandom.uuid), params: {answers: {account: SECRET}}.to_json, headers: {"Content-Type" => "application/json"}
      assert_equal "[FILTERED]", request.filtered_parameters["answers"]
      post finance_billie_command_confirm_path(SecureRandom.uuid), params: {token: "t" * 30, edits: [{ref: "a", field: "name", value: SECRET}]}.to_json,
        headers: {"Content-Type" => "application/json"}
      assert_equal "[FILTERED]", request.filtered_parameters["edits"]
    end
    assert_includes log, "Parameters:", "the request log line is still written"
    refute_includes log, "Pinecrest", "no private command text in the request log"
  end
end
