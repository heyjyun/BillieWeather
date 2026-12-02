require "test_helper"

# The receipt API refuses oversized bodies before parsing them (docs/qa/ocr/DEFECTS.md D-11).
# Synthetic data only.
class ClientApiReceiptLimitsTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"

  setup do
    @user = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    @auth = {"Authorization" => "Bearer #{response.parsed_body["token"]}"}
  end

  test "a body over the cap is 413 and writes nothing" do
    body = JSON.generate({receipt: {text: "TOTAL 4.00", padding: "x" * (ClientApi::V1::ReceiptsController::MAX_BODY + 1)}})
    assert_no_difference -> { Finance::Receipt.count } do
      post "/api/client/v1/finance/receipts", params: body, headers: @auth.merge("CONTENT_TYPE" => "application/json")
    end
    assert_response :content_too_large
    assert_equal "too_large", response.parsed_body["error"]
  end

  test "the largest allowed file still fits under the cap" do
    assert_operator ClientApi::V1::ReceiptsController::MAX_BODY, :>, ClientApi::V1::ReceiptsController::MAX_BASE64 + 400 * 600
  end

  test "an ordinary receipt is still accepted" do
    post "/api/client/v1/finance/receipts", headers: @auth, as: :json, params: {receipt: {lines: [{text: "SYNTHETIC CAFE", confidence: 0.9}, {text: "TOTAL 4.50", confidence: 0.9}]}}
    assert_response :created
  end
end
