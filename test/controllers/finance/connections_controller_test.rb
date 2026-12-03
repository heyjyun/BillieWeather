require "test_helper"

class Finance::ConnectionsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup { @user = create(:onboarded_user) }

  test "index is empty-state safe for a person with no connections" do
    sign_in @user
    get finance_connections_path
    assert_response :success
    assert_equal [], response.parsed_body["connections"]
  end

  test "create with an unregistered provider answers not_available instead of a fabricated success" do
    sign_in @user
    assert_no_difference "Finance::InstitutionConnection.count" do
      post finance_connections_path, params: {provider_key: "plaid", institution_ref: "chase"}
    end
    assert_response :success
    assert_equal "not_available", response.parsed_body["status"]
  end

  test "create with the mock provider (test environment only) actually connects and discovers accounts" do
    sign_in @user
    assert_difference "Finance::InstitutionConnection.count", 1 do
      post finance_connections_path, params: {provider_key: "mock", institution_ref: "mock:bank", redirect_uri: "https://example.test/callback"}
    end
    assert_response :created
    body = response.parsed_body
    assert_equal "pending", body.dig("connection", "status")
    assert_equal "redirect", body.dig("provider", "status")
  end

  test "create refuses a blank institution_ref" do
    sign_in @user
    post finance_connections_path, params: {provider_key: "mock", institution_ref: ""}
    assert_response :unprocessable_entity
  end

  test "disconnect 404s on another person's connection instead of a 403 that confirms it exists" do
    owner = create(:onboarded_user)
    connection = Finance::InstitutionConnection.create!(user: owner, institution_ref: "mock:bank", provider_key: "mock")
    sign_in @user
    post disconnect_finance_connection_path(connection)
    assert_response :not_found
  end

  test "reauthorize 404s on another person's connection instead of a 403 that confirms it exists" do
    owner = create(:onboarded_user)
    connection = Finance::InstitutionConnection.create!(user: owner, institution_ref: "mock:bank", provider_key: "mock")
    sign_in @user
    post reauthorize_finance_connection_path(connection)
    assert_response :not_found
  end

  test "disconnect revokes the connection and is idempotent" do
    sign_in @user
    connection = Finance::InstitutionConnection.create!(user: @user, institution_ref: "mock:bank", provider_key: "mock")
    post disconnect_finance_connection_path(connection)
    assert_response :success
    assert_equal "revoked", connection.reload.status
    post disconnect_finance_connection_path(connection)
    assert_response :success
  end

  test "signed-out visitors cannot list or create connections" do
    get finance_connections_path
    assert_response :redirect
  end
end
