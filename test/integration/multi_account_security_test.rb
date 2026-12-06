require "test_helper"
require_relative "../support/multi_account_test_helpers"
require_relative "../support/admin_test_helpers"

# Multi-Account 1.0, adversarial and negative paths (docs/architecture/multi-account.md §2, §5). A switch may only
# ever land on an account whose own website session is live and was opened in this browser.
class MultiAccountSecurityTest < ActionDispatch::IntegrationTest
  include MultiAccountTestHelpers
  include AdminTestHelpers

  setup do
    @alice = ma_user("alice-sec@example.com", "Alice")
    @bob = ma_user("bob-sec@example.com", "Bob")
    @mallory = ma_user("mallory-sec@example.com", "Mallory")
  end

  test "a forged user id cannot switch to an account that is not signed in on this browser" do
    ma_sign_in(@mallory)
    ma_switch(@alice)
    assert_redirected_to multi_accounts_path
    assert_equal I18n.t("billie.multi_account.not_available"), flash[:alert]
    assert_equal "mallory-sec@example.com", ma_current_email
    post switch_multi_account_path, params: {user_id: @alice.id}, as: :json
    assert_response :not_found
    post switch_multi_account_path, params: {user_id: "#{@alice.id} OR 1=1"}
    assert_equal "mallory-sec@example.com", ma_current_email
  end

  test "an edited or foreign account list cookie is ignored" do
    ma_sign_in(@mallory)
    cookies[DeviceAccounts::COOKIE] = Base64.strict_encode64({v: 1, a: [{u: @alice.id, s: "x" * 43}]}.to_json)
    ma_switch(@alice)
    assert_equal "mallory-sec@example.com", ma_current_email
    # A real list from another browser whose sessions were signed out opens nothing.
    victim = open_session { |client| ma_sign_in(@alice, client: client) }
    stolen = victim.cookies[DeviceAccounts::COOKIE]
    victim.delete sign_out_all_multi_accounts_path
    cookies[DeviceAccounts::COOKIE] = stolen
    ma_switch(@alice)
    assert_includes [new_user_session_path, multi_accounts_path], URI(response.location).path, "only a fresh sign-in can open Alice"
    refute_equal "alice-sec@example.com", ma_current_email
    assert_equal 0, UserSession.active.where(user: @alice).count
  end

  test "a listed account whose session ended asks for a fresh sign-in; Bob stays listed and one click away" do
    ma_sign_in(@alice)
    ma_add(@bob)
    UserSession.revoke_secret(ma_secret(@alice), kind: "web")
    ma_switch(@alice)
    assert_redirected_to new_user_session_path
    assert_equal @alice.email, session[:billie_login_hint]
    get new_user_session_path
    assert_select "input[name='user[email]'][value='#{@alice.email}']"
    assert_select ".bw-account-cancel", 1
    ma_switch(@bob)
    assert_equal "bob-sec@example.com", ma_current_email
  end

  test "revoked, expired, password-changed and locked sessions cannot be switched to or restored" do
    ma_sign_in(@alice)
    ma_add(@bob)
    alice = ma_session(@alice)
    {
      "revoked elsewhere" => -> { UserSession.revoke_all!(@alice, reason: "signed_out_elsewhere") },
      "expired" => -> { alice.update_columns(created_at: 31.days.ago, expires_at: 1.minute.ago) },
      "idle" => -> { alice.update_columns(last_used_at: (UserSession::IDLE + 1.hour).ago, created_at: 40.days.ago) },
      "password changed" => -> { @alice.update_columns(encrypted_password: Devise::Encryptor.digest(User, "changed-password-123456")) },
      "locked" => -> { @alice.update_columns(locked_at: Time.current) }
    }.each do |label, break_it|
      alice.update_columns(revoked_at: nil, revoke_reason: nil, expires_at: 1.day.from_now, last_used_at: Time.current)
      @alice.update_columns(locked_at: nil)
      break_it.call
      ma_switch(@alice)
      assert_redirected_to new_user_session_path, label
      assert_nil ma_current_email, "#{label}: not signed in as Alice"
      ma_switch(@bob)
      assert_equal "bob-sec@example.com", ma_current_email, "#{label}: Bob is one click away"
      get multi_accounts_path
      assert_select ".bw-account-manage-row[data-account-row='#{@alice.id}'] .bw-account-status", text: I18n.t("billie.multi_account.signed_out_status")
    end
  end

  test "switching to an administrator needs that administrator's own session, and switching away drops admin" do
    grant_admin!(@alice)
    ma_sign_in(@alice)
    get "/supportadmin"
    assert_response :success
    ma_add(@bob)
    get "/supportadmin"
    assert_response :not_found
    ma_switch(@alice)
    get "/supportadmin"
    assert_response :success
    ma_switch(@bob)
    UserSession.revoke_secret(ma_secret(@alice), kind: "web")
    ma_switch(@alice)
    get "/supportadmin"
    refute response.successful?, "a revoked administrator session is not restored"
    assert_includes [302, 404], response.status
  end

  test "a tab still showing the previous account cannot submit as the new one (CSRF rotates on switch)" do
    previous = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true
    get new_user_session_path
    token = css_select('meta[name="csrf-token"]').first["content"]
    post user_session_path, params: {authenticity_token: token, user: {email: @alice.email, password: PASSWORD}}
    get finance_dashboard_path
    token = css_select('meta[name="csrf-token"]').first["content"]
    post add_multi_account_path, params: {authenticity_token: token}
    get new_user_session_path
    token = css_select('meta[name="csrf-token"]').first["content"]
    post user_session_path, params: {authenticity_token: token, user: {email: @bob.email, password: PASSWORD}}
    get finance_settings_path
    bob_tab_token = css_select('meta[name="csrf-token"]').first["content"]
    # Another tab switches to Alice.
    post switch_multi_account_path, params: {user_id: @alice.id, authenticity_token: bob_tab_token}
    assert_redirected_to finance_dashboard_path
    # Bob's old tab submits a change with its old token: refused, Alice untouched.
    patch nickname_finance_settings_path, params: {authenticity_token: bob_tab_token, user: {nickname: "Hijacked"}}
    refute response.successful?
    assert_equal "Alice", @alice.reload.nickname
    assert_equal "Bob", @bob.reload.nickname
  ensure
    ActionController::Base.allow_forgery_protection = previous
  end

  test "a request tagged with the previous account's session is refused with 409" do
    ma_sign_in(@alice)
    ma_add(@bob)
    get finance_dashboard_path
    bob_tag = css_select('meta[name="billie-account"]').first["content"]
    assert_match(/\A\h{24}\z/, bob_tag)
    ma_switch(@alice)
    patch nickname_finance_settings_path, params: {user: {nickname: "Hijacked"}}, headers: {"X-Billie-Account" => bob_tag}
    assert_response :conflict
    assert_equal({"error" => "account_changed"}, response.parsed_body)
    assert_equal "Alice", @alice.reload.nickname
    # The current tag passes.
    get finance_dashboard_path
    alice_tag = css_select('meta[name="billie-account"]').first["content"]
    patch nickname_finance_settings_path, params: {user: {nickname: "Alice2"}}, headers: {"X-Billie-Account" => alice_tag}
    refute_equal 409, response.status
  end

  test "the remember-me cookie of one account never signs the browser back in after switching or adding" do
    ma_sign_in(@alice, remember: true)
    assert cookies["remember_user_token"].present?
    ma_add(@bob)
    assert cookies["remember_user_token"].blank?, "adding removes the remember-me cookie"
    cookies.delete("_billieweather_session")
    get finance_dashboard_path
    assert_redirected_to new_user_session_path, "nobody is signed in silently"
  end

  test "late page loads after a switch show only the new account's financial data" do
    account = Finance::BankAccount.create!(user: @alice, identity_key: "a" * 64, bank_name: "ZXQ Bank", name: "ZXQ Alice Wallet", currency: "USD", last4: "1111", kind: "cash")
    Finance::Transaction.create!(user: @alice, bank_account: account, entry_origin: "manual", kind: "expense", amount: -12.34,
      booked_on: Date.current, description: "ZXQ-ALICE-ONLY", category: "Groceries", category_source: "user")
    ma_sign_in(@alice)
    get finance_transactions_path
    assert_includes response.body, "ZXQ-ALICE-ONLY"
    ma_add(@bob)
    get finance_transactions_path
    assert_response :success
    refute_includes response.body, "ZXQ-ALICE-ONLY"
    refute_includes response.body, "ZXQ Alice Wallet"
    get finance_dashboard_path
    refute_includes response.body, "ZXQ-ALICE-ONLY"
    ma_switch(@alice)
    get finance_transactions_path
    assert_includes response.body, "ZXQ-ALICE-ONLY"
  end

  test "signing out of one account does not touch that account's other devices or other listed accounts" do
    ma_sign_in(@alice)
    phone = open_session { |client| ma_sign_in(@bob, client: client) }
    ma_add(@bob)
    delete destroy_user_session_path # signs Bob out of this browser only
    phone.get finance_dashboard_path
    assert_equal 200, phone.response.status
    ma_switch(@alice)
    assert_equal "alice-sec@example.com", ma_current_email
  end

  test "a slow response that started as the previous account does not restore it after a switch" do
    ma_sign_in(@alice)
    ma_add(@bob)
    get finance_dashboard_path
    bob_cookie = cookies["_billieweather_session"]
    ma_switch(@alice)
    # The request Bob's page sent before the switch completes now, carrying Bob's cookie.
    late = open_session { |client| client.cookies["_billieweather_session"] = bob_cookie }
    late.get finance_dashboard_path
    assert_equal 200, late.response.status
    session_cookies = Array(late.response.headers["Set-Cookie"]).join("\n").lines.grep(/\A_billieweather_session=/)
    assert_empty session_cookies, "an unchanged session is not written back over the browser's current one"
    assert_equal "alice-sec@example.com", ma_current_email
  end

  test "switch and manage responses are never cached" do
    ma_sign_in(@alice)
    ma_add(@bob)
    ma_switch(@alice)
    assert_equal "no-store", response.headers["Cache-Control"]
    get multi_accounts_path
    assert_equal "no-store", response.headers["Cache-Control"]
  end

  test "the account list cookie is encrypted, HttpOnly and holds no email or name" do
    ma_sign_in(@alice)
    header = Array(response.headers["Set-Cookie"]).join("\n").lines.find { |line| line.start_with?("#{DeviceAccounts::COOKIE}=") }
    assert header, "list cookie set at sign-in"
    assert_match(/httponly/i, header)
    assert_match(/samesite=lax/i, header)
    refute_includes header, "alice"
    refute_includes Base64.decode64(cookies[DeviceAccounts::COOKIE].to_s.split("--").first.to_s), "alice-sec"
  end

  test "closed public registration stays closed on the add-account page" do
    ma_sign_in(@alice)
    post add_multi_account_path
    follow_redirect!
    assert_select ".bw-auth-card a[href='#{new_user_registration_path}']", 0
  end
end
