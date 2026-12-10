require "test_helper"

class ClientApi::V1::AccountCategoriesControllerTest < ActionDispatch::IntegrationTest
  setup { @user = create(:onboarded_user) }

  def auth_headers(user = @user) = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(user).first}"}

  test "index seeds and lists the five default categories" do
    get "/api/client/v1/account_categories", headers: auth_headers
    assert_response :success
    assert_equal 5, response.parsed_body["categories"].count { |c| c["built_in"] }
  end

  test "create, update, move and destroy follow the same rules as the website" do
    post "/api/client/v1/account_categories", params: {name: "Travel"}, headers: auth_headers
    assert_response :created
    id = response.parsed_body["id"]

    patch "/api/client/v1/account_categories/#{id}", params: {name: "Travel Fund"}, headers: auth_headers
    assert_response :success
    assert_equal "Travel Fund", Finance::AccountCategory.find(id).name

    grandchild = Finance::AccountCategory.create!(user_id: @user.id, name: "Grandchild")
    post "/api/client/v1/account_categories/#{grandchild.id}/move", params: {parent_id: id}, headers: auth_headers
    assert_response :success
    post "/api/client/v1/account_categories/#{Finance::AccountCategory.create!(user_id: @user.id, name: "X").id}/move",
      params: {parent_id: grandchild.id}, headers: auth_headers
    assert_response :unprocessable_entity
    # PWA-157: a stable code, not the model's internal exception text.
    assert_equal({"error" => "invalid_move"}, response.parsed_body)

    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD", account_category_id: id, category_auto_assigned: false)
    delete "/api/client/v1/account_categories/#{id}", headers: auth_headers
    assert_response :no_content
    assert_nil account.reload.account_category_id
    assert account.category_auto_assigned
  end

  test "restore_defaults recreates only what's missing" do
    get "/api/client/v1/account_categories", headers: auth_headers
    @user.finance_account_categories.find_by(built_in_key: "other").destroy!
    post "/api/client/v1/account_categories/restore_defaults", headers: auth_headers
    assert_response :success
    assert @user.finance_account_categories.exists?(built_in_key: "other")
  end

  test "anonymous requests are unauthorized" do
    get "/api/client/v1/account_categories"
    assert_response :unauthorized
  end
end
