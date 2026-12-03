require "test_helper"

class Finance::DataHubControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  test "redirects to Statement Import until the website Hub view itself is built" do
    sign_in create(:onboarded_user)
    get finance_data_hub_path
    assert_redirected_to finance_statements_path
  end

  test "signed-out visitors are sent to sign in, not redirected straight to Statement Import" do
    get finance_data_hub_path
    assert_response :redirect
    assert_no_match finance_statements_path, response.location
  end
end
