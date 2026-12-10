require "test_helper"

# WS10, post-deletion credential refusal. After "Delete my account" (AccountDeletion) every credential the
# person held is refused, so a device that keeps syncing cannot write data back for the deleted account
# (no resurrection). One test per credential type the code issues:
#   - the app's bearer session (ClientApi::SessionToken, a "app" UserSession),
#   - the website's session cookie (a "web" UserSession inside the encrypted Devise cookie),
#   - the receipt-only capture token (Finance::CaptureToken, "bwc_..."),
#   - a Doorkeeper/Platform access token (Api::V1, when BILLIE_PLATFORM_OAUTH is enabled).
# A second, untouched account's credentials must keep working. Synthetic users only.
class DeletedAccountSyncTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"
  ROW = {booked_on: "2026-02-01", description: "SYNTHETIC GROCER", amount: "-3.00", category: "Shopping", tax_review: false, excluded: false}.freeze
  RECEIPT = {receipt: {lines: [{text: "SYNTHETIC CAFE", confidence: 0.9}, {text: "TOTAL 4.50", confidence: 0.9}]}}.freeze
  REFUSED = [401, 403, 404].freeze

  setup do
    @previous_oauth = ENV["BILLIE_PLATFORM_OAUTH"]
    @user = create(:onboarded_user, email: "gone-sync@example.com", password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    @other = create(:onboarded_user, email: "stays-sync@example.com", password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    @user_id = @user.id
  end

  teardown { @previous_oauth.nil? ? ENV.delete("BILLIE_PLATFORM_OAUTH") : ENV["BILLIE_PLATFORM_OAUTH"] = @previous_oauth }

  def app_token_for(email)
    post "/api/client/v1/session", params: {email: email, password: PASSWORD}, as: :json
    assert_response :success
    {"Authorization" => "Bearer #{response.parsed_body["token"]}"}
  end

  def delete_account!(user)
    deletion = ClientApiDeletionHelper.call(user)
    assert deletion.call, "the deletion itself succeeds: #{deletion.error}"
    assert_not User.exists?(@user_id)
  end

  def rows_for_deleted_user
    [Finance::Statement, Finance::Transaction, Finance::Receipt, Finance::Profile, Finance::Category, Finance::Book].sum do |model|
      model.where(user_id: @user_id).count
    end
  end

  def upload(headers, sha: "c" * 64)
    post "/api/client/v1/finance/statements", headers: headers, as: :json,
      params: {statement: {filename: "app.csv", currency: "USD", sha256: sha, transactions: [ROW]}}
  end

  def assert_refused_status
    assert_includes REFUSED, response.status, "expected a refusal, got #{response.status}: #{response.body.first(200)}"
  end

  test "the app's bearer session is refused for a read and a statement upload after the account is deleted" do
    stale = app_token_for(@user.email)
    kept = app_token_for(@other.email)
    get "/api/client/v1/finance", headers: stale, as: :json
    assert_response :success, "the token works before deletion"

    delete_account!(@user)

    assert_equal 0, UserSession.where(user_id: @user_id).count
    get "/api/client/v1/finance", headers: stale, as: :json
    assert_refused_status
    get "/api/client/v1/finance/transactions", headers: stale
    assert_refused_status
    get "/api/client/v1/session", headers: stale, as: :json
    assert_refused_status
    upload(stale)
    assert_refused_status
    post "/api/client/v1/finance/receipts", headers: stale, as: :json, params: RECEIPT
    assert_refused_status
    assert_equal 0, rows_for_deleted_user, "no row was created for the deleted user id"

    get "/api/client/v1/finance", headers: kept, as: :json
    assert_response :success, "another account's token still works"
    upload(kept, sha: "d" * 64)
    assert_response :success
    assert_equal 1, Finance::Statement.where(user_id: @other.id).count
  end

  test "a signed-in website session cookie is refused for a page and a write after the account is deleted" do
    team = @user.current_team
    post "/users/sign_in", params: {user: {email: @user.email, password: PASSWORD}}
    # A write, not a page: pages need the JavaScript build, which a test run does not have.
    patch "/account/teams/#{team.id}", params: {team: {name: "Renamed while signed in"}}
    assert_equal "Renamed while signed in", team.reload.name, "the cookie works before deletion"
    copied = cookies.to_hash

    delete_account!(@user)

    # A browser that still holds the copied cookie (the account was deleted elsewhere, so nothing cleared it).
    open_session do |browser|
      copied.each { |name, value| browser.cookies[name] = value }
      browser.get "/account/teams/#{team.id}"
      assert(browser.response.redirect? || REFUSED.include?(browser.response.status), "read got #{browser.response.status}")
      assert_no_match(%r{/account/teams/#{team.id}\z}, browser.response.location.to_s)
      browser.patch "/account/teams/#{team.id}", params: {team: {name: "Resurrected"}}
      assert(browser.response.redirect? || REFUSED.include?(browser.response.status), "write got #{browser.response.status}")
      browser.post "/api/client/v1/finance/statements", as: :json,
        params: {statement: {filename: "a.csv", currency: "USD", sha256: "e" * 64, transactions: [ROW]}}
      assert_includes REFUSED, browser.response.status
    end
    assert_not Team.exists?(team.id)
    assert_equal 0, rows_for_deleted_user

    open_session do |browser|
      browser.post "/users/sign_in", params: {user: {email: @other.email, password: PASSWORD}}
      browser.patch "/account/teams/#{@other.current_team.id}", params: {team: {name: "Other renamed"}}
      assert_equal "Other renamed", @other.current_team.reload.name, "another account's browser session still works"
    end
  end

  test "a receipt capture token is refused for creating and reading a receipt after the account is deleted" do
    record, token = Finance::CaptureToken.issue!(user: @user, name: "Shortcut")
    _, other_token = Finance::CaptureToken.issue!(user: @other, name: "Shortcut")
    headers = {"Authorization" => "Bearer #{token}"}
    post "/api/client/v1/finance/receipts", headers: headers, as: :json, params: RECEIPT
    assert_response :created, "the token works before deletion"
    receipt_id = response.parsed_body.dig("receipt", "id")

    delete_account!(@user)

    assert_not Finance::CaptureToken.exists?(record.id)
    post "/api/client/v1/finance/receipts", headers: headers, as: :json, params: RECEIPT
    assert_refused_status
    get "/api/client/v1/finance/receipts/#{receipt_id}", headers: headers
    assert_refused_status
    assert_equal 0, rows_for_deleted_user
    assert_nil Finance::CaptureToken.authenticate(token)

    post "/api/client/v1/finance/receipts", headers: {"Authorization" => "Bearer #{other_token}"}, as: :json, params: RECEIPT
    assert_response :created, "another account's capture token still works"
  end

  test "a Doorkeeper access token is refused on /api/v1 for a read and a write after the account is deleted" do
    ENV["BILLIE_PLATFORM_OAUTH"] = "enabled"
    # The application lives in the other account's team (a platform application adds a second member to its
    # team, which would block deleting @user); the token row names only its resource owner.
    application = create(:platform_application, team: @other.current_team)
    token = Platform::AccessToken.create!(resource_owner_id: @user.id, application: application, token: SecureRandom.hex, scopes: "read write delete")
    other_app = create(:platform_application, team: @other.current_team)
    other_token = Platform::AccessToken.create!(resource_owner_id: @other.id, application: other_app, token: SecureRandom.hex, scopes: "read write delete")
    headers = {"Authorization" => "Bearer #{token.token}"}
    team_id = @user.current_team.id

    get "/api/v1/users/#{@user_id}", headers: headers
    assert_response :success, "the token works before deletion"

    delete_account!(@user)

    assert_equal 0, Doorkeeper.config.access_token_model.where(resource_owner_id: @user_id).count
    get "/api/v1/users/#{@user_id}", headers: headers
    assert_refused_status
    get "/api/v1/teams", headers: headers
    assert_refused_status
    assert_no_difference -> { Team.count + Membership.count + Invitation.count } do
      patch "/api/v1/teams/#{team_id}", params: {team: {name: "Resurrected"}}, headers: headers
      assert_refused_status
      post "/api/v1/teams/#{team_id}/invitations", headers: headers,
        params: {invitation: {email: "x@example.com", membership_attributes: {role_ids: ["admin"]}}}
      assert_refused_status
    end
    assert_not Team.exists?(team_id)

    get "/api/v1/users/#{@other.id}", headers: {"Authorization" => "Bearer #{other_token.token}"}
    assert_response :success, "another account's token still works"
  end

  # The same checks through the HTTP endpoint the person uses (DELETE /users), where the credential that
  # made the request is the one that must stop working, along with every other one.
  test "deleting through the website endpoint ends the app token held by another device" do
    device = app_token_for(@user.email)
    post "/users/sign_in", params: {user: {email: @user.email, password: PASSWORD}}
    delete "/users", params: {user: {current_password: PASSWORD, confirm_email: @user.email}}
    assert_not User.exists?(@user_id), "the website endpoint deleted the account: #{flash[:alert]}"

    get "/api/client/v1/finance", headers: device, as: :json
    assert_refused_status
    upload(device)
    assert_refused_status
    assert_equal 0, rows_for_deleted_user
  end
end

# Kept inside the test file so it reads the same on HEAD and on the working tree.
module ClientApiDeletionHelper
  def self.call(user) = AccountDeletion.new(user, password: DeletedAccountSyncTest::PASSWORD, confirmation: user.email)
end
