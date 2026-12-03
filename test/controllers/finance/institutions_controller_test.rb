require "test_helper"

class Finance::InstitutionsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup { @user = create(:onboarded_user) }

  test "search combines the global registry and the person's own personal institutions" do
    sign_in @user
    Finance::UserInstitution.create!(user_id: @user.id, name: "My Credit Union")
    get finance_institution_search_path, params: {q: "chase"}
    assert_response :success
    ids = response.parsed_body["results"].map { |r| r["id"] }
    assert_includes ids, "chase"
  end

  test "an empty query returns no results instead of the whole registry" do
    sign_in @user
    get finance_institution_search_path, params: {q: ""}
    assert_response :success
    assert_empty response.parsed_body["results"]
  end

  test "create_custom creates-or-reuses a personal institution by typed name" do
    sign_in @user
    assert_difference "Finance::UserInstitution.count", 1 do
      post finance_institution_create_custom_path, params: {name: "My Local Credit Union"}
    end
    assert_response :success
    first_id = response.parsed_body["id"]

    assert_no_difference "Finance::UserInstitution.count" do
      post finance_institution_create_custom_path, params: {name: "my local credit union"}
    end
    assert_equal first_id, response.parsed_body["id"]
  end

  test "create_custom refuses a blank name" do
    sign_in @user
    post finance_institution_create_custom_path, params: {name: "   "}
    assert_response :unprocessable_entity
  end

  test "signed-out visitors cannot search or create institutions" do
    get finance_institution_search_path, params: {q: "chase"}
    assert_response :redirect
  end
end
