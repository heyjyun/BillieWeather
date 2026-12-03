require "test_helper"

class ClientApi::V1::UserInstitutionsControllerTest < ActionDispatch::IntegrationTest
  setup { @user = create(:onboarded_user) }

  def auth_headers(user = @user) = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(user).first}"}

  test "index lists only this person's personal institutions" do
    Finance::UserInstitution.create!(user_id: @user.id, name: "Mine")
    other = create(:onboarded_user)
    Finance::UserInstitution.create!(user_id: other.id, name: "Theirs")
    get "/api/client/v1/user_institutions", headers: auth_headers
    assert_response :success
    assert_equal ["Mine"], response.parsed_body["institutions"].map { |i| i["name"] }
  end

  test "update renames and merge/destroy behave like the website" do
    institution = Finance::UserInstitution.create!(user_id: @user.id, name: "Old")
    patch "/api/client/v1/user_institutions/#{institution.id}", params: {name: "New"}, headers: auth_headers
    assert_response :success
    assert_equal "New", institution.reload.name

    keep = Finance::UserInstitution.create!(user_id: @user.id, name: "Keep")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD", user_institution: institution)
    post "/api/client/v1/user_institutions/#{institution.id}/merge", params: {target_id: keep.id}, headers: auth_headers
    assert_response :success
    refute Finance::UserInstitution.exists?(institution.id)
    assert_equal keep.id, account.reload.user_institution_id

    delete "/api/client/v1/user_institutions/#{keep.id}", headers: auth_headers
    assert_response :no_content
    assert_nil account.reload.user_institution_id
  end

  test "anonymous requests are unauthorized" do
    get "/api/client/v1/user_institutions"
    assert_response :unauthorized
  end
end
