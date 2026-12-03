require "test_helper"

class ClientApi::V1::InstitutionsControllerTest < ActionDispatch::IntegrationTest
  test "signed-in apps can search; anonymous requests cannot" do
    get "/api/client/v1/institutions/search", params: {q: "chase"}
    assert_response :unauthorized

    user = create(:onboarded_user)
    get "/api/client/v1/institutions/search", params: {q: "chase"},
      headers: {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(user).first}"}
    assert_response :success
    assert_includes response.parsed_body["results"].map { |r| r["id"] }, "chase"
  end
end
