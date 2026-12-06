require "test_helper"
require_relative "../support/multi_account_test_helpers"

# Multi-Account 1.0 on the website: several BillieWeather users signed in on one browser, switched without
# re-entering credentials (docs/architecture/multi-account.md §2). The adversarial cases are in
# multi_account_security_test.rb.
class MultiAccountWebTest < ActionDispatch::IntegrationTest
  include MultiAccountTestHelpers

  def with_env(values)
    before = values.keys.to_h { |key| [key, ENV[key]] }
    values.each { |key, value| ENV[key] = value }
    yield
  ensure
    before&.each { |key, value| ENV[key] = value }
  end

  setup do
    @alice = ma_user("alice-ma@example.com", "Alice")
    @bob = ma_user("bob-ma@example.com", "Bob")
    @carol = ma_user("carol-ma@example.com", "Carol")
  end

  test "a single account keeps a compact selector: avatar, name, email and chevron; actions only inside the menu" do
    ma_sign_in(@alice)
    get finance_dashboard_path
    assert_response :success
    assert_select ".bw-sidebar-bottom details.bw-account-menu:not([open])", 1
    assert_select ".bw-account-trigger" do
      assert_select ".bw-account-avatar", text: "A"
      assert_select ".bw-account-text strong", text: "Alice"
      assert_select ".bw-account-text small", text: "alice-ma@example.com"
      assert_select ".bw-account-chevron", 1
      assert_select "form, button, a", 0
    end
    # Every action lives in the (closed) popover; nothing else in the sidebar bottom.
    assert_select ".bw-sidebar-bottom > :not(details.bw-account-menu)", 0
    assert_select "#switch-account", 0
    assert_select ".bw-account-popover [role=menuitemradio][aria-checked=true]", 1
    assert_select ".bw-account-popover form[action='#{add_multi_account_path}']", 1
    assert_select ".bw-account-popover a[href='#{multi_accounts_path}']", 1
    assert_select ".bw-account-popover form[action='#{destroy_user_session_path}']", 1
    assert_select ".bw-account-popover form[action='#{sign_out_all_multi_accounts_path}']", 1
    # Settings keeps its place in the module navigation.
    assert_select ".bw-sidebar a[href='#{finance_settings_path}']", minimum: 1
    assert_equal [@alice.id], ma_device_list.map { |item| item["u"] }
  end

  test "adding a second account keeps the first one signed in, and the menu lists both" do
    ma_sign_in(@alice)
    alice_secret = ma_secret(@alice)
    post add_multi_account_path
    follow_redirect!
    assert_response :success
    assert_select "h1", text: I18n.t("billie.multi_account.add_title")
    assert_select ".bw-account-cancel", 1
    assert_select ".bw-auth-card a[href='#{new_user_registration_path}']", 0, "adding an account never offers sign-up"

    ma_sign_in(@bob)
    assert_equal "bob-ma@example.com", ma_current_email
    assert_equal [@bob.id, @alice.id], ma_device_list.map { |item| item["u"] }
    assert_equal alice_secret, ma_secret(@alice), "Alice's session is kept, not replaced"
    assert UserSession.active_for(alice_secret, kind: "web"), "Alice is still signed in"
    assert_select ".bw-account-popover form[action='#{switch_multi_account_path}'] button[aria-checked=false]", 1
    assert_select ".bw-account-popover", text: /Alice/
  end

  test "cancelling Add another account returns to the previous account without a password" do
    ma_sign_in(@alice)
    post add_multi_account_path
    ma_switch(@alice)
    assert_redirected_to finance_dashboard_path
    assert_equal "alice-ma@example.com", ma_current_email
  end

  test "switching uses each account's own session: repeatedly, with no new sessions and no credentials" do
    ma_sign_in(@alice)
    ma_add(@bob)
    ma_add(@carol)
    sessions = UserSession.where(kind: "web").count
    [@alice, @bob, @carol, @bob, @alice, @carol, @alice].each do |user|
      ma_switch(user)
      assert_redirected_to finance_dashboard_path
      assert_equal user.email, ma_current_email
      assert_equal user.id, ma_device_list.first["u"], "most recently used first"
    end
    assert_equal sessions, UserSession.where(kind: "web").count
    assert_equal 3, UserSession.active.where(kind: "web").count
    assert_equal 3, LoginEvent.where(authentication_method: "account_switch").where.not(user_id: nil).distinct.count(:user_id)
  end

  test "switching gives the browser a new session and CSRF token and drops the previous account's per-browser state" do
    ma_sign_in(@alice)
    ma_add(@bob)
    get finance_dashboard_path
    bob_session_id = session.id.to_s
    bob_tag = css_select('meta[name="billie-account"]').first["content"]
    post dismiss_nickname_prompt_finance_settings_path
    assert session[:nickname_prompt_dismissed], "per-browser state was set for Bob"
    ma_switch(@alice)
    get finance_dashboard_path
    refute_equal bob_session_id, session.id.to_s, "new session id"
    refute_equal bob_tag, css_select('meta[name="billie-account"]').first["content"]
    assert_nil session[:nickname_prompt_dismissed], "Bob's per-browser state does not follow Alice"
  end

  test "signing in again as a listed account replaces its older session: no duplicate entries" do
    ma_sign_in(@alice)
    old_secret = ma_secret(@alice)
    ma_add(@bob)
    ma_add(@alice)
    get finance_dashboard_path
    assert_equal [@alice.id, @bob.id], ma_device_list.map { |item| item["u"] }
    refute_equal old_secret, ma_secret(@alice)
    assert_equal "replaced", UserSession.find_by(token_digest: UserSession.digest(old_secret)).revoke_reason
    assert_select ".bw-account-popover [role=menuitemradio]", 2
  end

  test "the number of accounts on one browser is limited" do
    with_env("BILLIE_MULTI_ACCOUNT_LIMIT" => "2") do
      ma_sign_in(@alice)
      ma_add(@bob)
      post add_multi_account_path
      assert_redirected_to multi_accounts_path
      assert_equal I18n.t("billie.multi_account.limit_reached", count: 2), flash[:alert]
      assert_equal "bob-ma@example.com", ma_current_email, "a refused add keeps the current account"
    end
  end

  test "signing out of the current account keeps the others and shows them to choose from" do
    ma_sign_in(@alice)
    ma_add(@bob)
    bob_secret = ma_secret(@bob)
    alice_secret = ma_secret(@alice)
    delete destroy_user_session_path
    assert_redirected_to new_user_session_path
    assert_equal I18n.t("billie.multi_account.signed_out_current"), flash[:notice]
    assert_nil UserSession.active_for(bob_secret, kind: "web"), "Bob's session here ended"
    assert UserSession.active_for(alice_secret, kind: "web"), "Alice stays signed in"
    assert_equal [@alice.id], ma_device_list.map { |item| item["u"] }
    get finance_dashboard_path
    assert_redirected_to new_user_session_path, "nobody is switched to silently"
    get new_user_session_path
    assert_select ".bw-account-chooser .bw-account-choice", 1
    assert_select ".bw-account-chooser", text: /Alice/
    ma_switch(@alice)
    assert_equal "alice-ma@example.com", ma_current_email
  end

  test "signing out of all accounts ends this browser's sessions only" do
    ma_sign_in(@alice)
    elsewhere = open_session { |other| ma_sign_in(@alice, client: other) }
    ma_add(@bob)
    secrets = [ma_secret(@alice), ma_secret(@bob)]
    delete sign_out_all_multi_accounts_path
    assert_redirected_to new_user_session_path
    secrets.each { |secret| assert_nil UserSession.active_for(secret, kind: "web") }
    assert_empty ma_device_list
    get finance_dashboard_path
    assert_redirected_to new_user_session_path
    elsewhere.get finance_dashboard_path
    assert_equal 200, elsewhere.response.status, "Alice's other browser is not affected"
  end

  test "removing a remembered account signs it out here and never deletes it" do
    ma_sign_in(@alice)
    ma_add(@bob)
    alice_secret = ma_secret(@alice)
    delete multi_account_path(@alice.id)
    assert_redirected_to multi_accounts_path
    assert_nil UserSession.active_for(alice_secret, kind: "web")
    assert User.exists?(@alice.id)
    assert_equal [@bob.id], ma_device_list.map { |item| item["u"] }
    assert_equal "bob-ma@example.com", ma_current_email
  end

  test "Manage accounts lists this browser's accounts with their status" do
    ma_sign_in(@alice)
    ma_add(@bob)
    UserSession.revoke_secret(ma_secret(@alice), kind: "web")
    get multi_accounts_path
    assert_response :success
    assert_equal "no-store", response.headers["Cache-Control"]
    assert_select ".bw-account-manage-row", 2
    assert_select ".bw-account-manage-row[data-account-row='#{@bob.id}'] .bw-account-status", text: I18n.t("billie.multi_account.current_status")
    assert_select ".bw-account-manage-row[data-account-row='#{@alice.id}'] .bw-account-status", text: I18n.t("billie.multi_account.signed_out_status")
    assert_select ".bw-account-manage-note", text: I18n.t("billie.multi_account.remove_note")
  end

  test "after a browser restart only remembered, still valid sessions are offered, each needing one click" do
    ma_sign_in(@alice, remember: true)
    ma_add(@bob, remember: true)
    ma_switch(@alice) # a switch removes the remember-me cookie, so nobody comes back on their own
    UserSession.revoke_secret(ma_secret(@bob), kind: "web")
    ma_restart_browser
    get finance_dashboard_path
    assert_redirected_to new_user_session_path
    get new_user_session_path
    assert_select ".bw-account-choice", 2
    assert_select ".bw-account-choice", text: /#{I18n.t("billie.multi_account.signed_out_status")}/, count: 1
    assert_select "#chooser-sign-out-all", 1
    ma_switch(@bob)
    assert_redirected_to new_user_session_path, "a revoked session is never restored"
    get new_user_session_path
    assert_select "input[name='user[email]'][value='bob-ma@example.com']"
    ma_switch(@alice)
    assert_equal "alice-ma@example.com", ma_current_email
  end

  test "closing the browser signs out every account that was not signed in with Remember me" do
    ma_sign_in(@carol, remember: true)
    ma_add(@alice)
    ma_add(@bob)
    alice_secret, bob_secret, carol_secret = ma_secret(@alice), ma_secret(@bob), ma_secret(@carol)
    ma_restart_browser
    get new_user_session_path
    assert_select ".bw-account-choice", 1
    assert_select ".bw-account-chooser", text: /Carol/
    assert_nil UserSession.active_for(alice_secret, kind: "web"), "not remembered: signed out, not left orphaned"
    assert_nil UserSession.active_for(bob_secret, kind: "web")
    assert UserSession.active_for(carol_secret, kind: "web")
    assert_equal [@carol.id], ma_device_list.map { |item| item["u"] }
  end

  test "without any remembered account the list ends with the browser" do
    ma_sign_in(@alice)
    header = Array(response.headers["Set-Cookie"]).join("\n").lines.find { |line| line.start_with?("#{DeviceAccounts::COOKIE}=") }
    refute_match(/expires=/i, header, "a browser-session cookie")
    ma_add(@bob, remember: true)
    header = Array(response.headers["Set-Cookie"]).join("\n").lines.find { |line| line.start_with?("#{DeviceAccounts::COOKIE}=") }
    assert_match(/expires=/i, header, "persists once it holds a remembered account")
  end

  test "Sign out of all accounts on the sign-in page ends every listed session" do
    ma_sign_in(@alice, remember: true)
    ma_add(@bob, remember: true)
    secrets = [ma_secret(@alice), ma_secret(@bob)]
    delete destroy_user_session_path
    get new_user_session_path
    assert_select "#chooser-sign-out-all", 1
    delete sign_out_all_multi_accounts_path
    assert_redirected_to new_user_session_path
    secrets.each { |secret| assert_nil UserSession.active_for(secret, kind: "web") }
    get new_user_session_path
    assert_select ".bw-account-chooser", 0
  end

  test "on HTTPS the list cookie uses the __Host- prefix" do
    https!
    ma_sign_in(@alice)
    names = Array(response.headers["Set-Cookie"]).join("\n").lines.map { |line| line.split("=", 2).first }
    assert_includes names, DeviceAccounts::SECURE_COOKIE
    refute_includes names, DeviceAccounts::COOKIE
    header = Array(response.headers["Set-Cookie"]).join("\n").lines.find { |line| line.start_with?("#{DeviceAccounts::SECURE_COOKIE}=") }
    assert_match(/secure/i, header)
    assert_match(/path=\//i, header)
    refute_match(/domain=/i, header)
  end

  test "an existing single-account browser from before Multi-Account keeps working" do
    sign_in_legacy = open_session do |client|
      client.post user_session_path, params: {user: {email: @alice.email, password: PASSWORD}}
      client.cookies.delete(DeviceAccounts::COOKIE) # as if signed in before this release
    end
    sign_in_legacy.get finance_dashboard_path
    assert_equal 200, sign_in_legacy.response.status
    sign_in_legacy.post add_multi_account_path
    assert_equal [@alice.id], ma_device_list(sign_in_legacy).map { |item| item["u"] }
  end

  test "demo accounts keep the plain account block and are never listed" do
    demo = Finance::DemoAccount.create!(locale: :en)
    post user_session_path, params: {user: {email: @alice.email, password: PASSWORD}}
    delete destroy_user_session_path
    sign_in_as_demo = open_session do |client|
      client.post "/demo"
    end
    sign_in_as_demo.get finance_dashboard_path
    if sign_in_as_demo.response.successful?
      assert_empty sign_in_as_demo.css_select(".bw-account-menu")
      assert_empty ma_device_list(sign_in_as_demo)
    end
    refute DeviceAccounts.listable?(demo)
  rescue Finance::DemoAccount::Unavailable
    skip "demo accounts unavailable in this environment"
  end
end
