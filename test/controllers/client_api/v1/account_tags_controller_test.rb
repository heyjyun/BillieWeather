require "test_helper"

class ClientApi::V1::AccountTagsControllerTest < ActionDispatch::IntegrationTest
  setup { @user = create(:onboarded_user) }

  def auth_headers(user = @user) = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(user).first}"}

  test "create, update, merge and destroy follow the same rules as the website" do
    post "/api/client/v1/account_tags", params: {name: "Shared"}, headers: auth_headers
    assert_response :created
    id = response.parsed_body["id"]

    patch "/api/client/v1/account_tags/#{id}", params: {name: "Joint"}, headers: auth_headers
    assert_response :success
    assert_equal "Joint", Finance::Tag.find(id).name

    survivor = Finance::Tag.create!(user_id: @user.id, name: "Keep")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD")
    account.tag_ids = [id]
    post "/api/client/v1/account_tags/#{id}/merge", params: {target_id: survivor.id}, headers: auth_headers
    assert_response :success
    refute Finance::Tag.exists?(id)
    assert_equal [survivor.id], account.reload.tag_ids

    delete "/api/client/v1/account_tags/#{survivor.id}", headers: auth_headers
    assert_response :no_content
    assert account.reload.persisted?
  end

  test "index lists tags with account and transaction counts" do
    tag = Finance::Tag.create!(user_id: @user.id, name: "Solo")
    get "/api/client/v1/account_tags", headers: auth_headers
    assert_response :success
    row = response.parsed_body["tags"].find { |t| t["id"] == tag.id }
    assert_equal 0, row["account_count"]
  end

  test "anonymous requests are unauthorized" do
    get "/api/client/v1/account_tags"
    assert_response :unauthorized
  end
end
