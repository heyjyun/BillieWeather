require "test_helper"

class ClientApi::V1::AboutControllerTest < ActionDispatch::IntegrationTest
  test "signed-in apps read the deployed release and API contract; anonymous visitors cannot" do
    get "/api/client/v1/about"
    assert_response :unauthorized
    user = create(:onboarded_user)
    get "/api/client/v1/about", headers: {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(user).first}"}
    assert_response :success
    body = response.parsed_body
    assert_equal "client/v1", body["api_contract"]
    assert_equal BillieRelease.version, body["version"]
    refute body.key?("developer"), "ordinary accounts get no diagnostics"
    assert_equal "no-store", response.headers["Cache-Control"]
  end
end

class AboutSettingsSectionTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  test "Account Settings shows About BillieWeather with real metadata and no diagnostics for ordinary accounts" do
    sign_in create(:onboarded_user)
    get finance_settings_category_path("account"), params: {locale: "en"}
    assert_response :success
    assert_select "#settings-about h2", text: "About BillieWeather"
    assert_select "#settings-about dd", text: BillieRelease.version
    assert_select "#settings-about dd", text: "client/v1"
    assert_select "#settings-about details", count: 0
  end
end
