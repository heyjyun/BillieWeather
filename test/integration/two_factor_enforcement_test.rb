require "test_helper"

# Administrator access (owner policy 2026-12-01, final): an ordinary signed-in session of an account whose
# finance_owner_uid the server lists in BILLIE_ADMIN_OWNER_IDS. No second factor or other extra step is required.
class TwoFactorEnforcementTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  def with_admins(value)
    previous = ENV["BILLIE_ADMIN_OWNER_IDS"]
    ENV["BILLIE_ADMIN_OWNER_IDS"] = value
    yield
  ensure
    ENV["BILLIE_ADMIN_OWNER_IDS"] = previous
  end

  test "a listed account is an administrator without two-factor; the list holds owner ids, never user ids" do
    user = FactoryBot.create(:onboarded_user)
    refute user.otp_required_for_login
    with_admins(" #{user.finance_owner_uid.upcase} , other") { assert user.developer? }
    with_admins(user.id.to_s) { refute user.developer? }
    with_admins("") { refute user.developer? }
    with_admins(",,") { refute user.developer? }
  end

  test "two-factor does not change administrator status either way" do
    user = FactoryBot.create(:two_factor_user)
    with_admins(user.finance_owner_uid) do
      assert user.developer?
      user.update!(otp_required_for_login: false)
      assert user.reload.developer?
    end
    refute FactoryBot.create(:two_factor_user).developer?, "two-factor without being listed grants nothing"
  end

  test "an address, a partial id, a demo account or an app agent is never an administrator" do
    named = FactoryBot.create(:onboarded_user, email: "admin@billieweather.com")
    other = FactoryBot.create(:onboarded_user)
    with_admins("#{named.finance_owner_uid[0, 8]},#{other.finance_owner_uid}") { refute named.developer? }
    demo = FactoryBot.create(:onboarded_user)
    with_admins(demo.finance_owner_uid) do
      demo.define_singleton_method(:demo?) { true }
      refute demo.developer?
    end
  end

  test "administrator pages open with a normal session for a listed account, and stay closed to everyone else" do
    admin = FactoryBot.create(:onboarded_user, usage_region: "US")
    person = FactoryBot.create(:onboarded_user, usage_region: "US")
    with_admins(admin.finance_owner_uid) do
      get admin_root_path
      assert_redirected_to new_user_session_path
      sign_in person
      [admin_root_path, admin_login_history_path, admin_login_history_export_path].each do |path|
        get path
        assert_response :not_found, path
      end
      sign_out person
      sign_in admin
      get admin_root_path
      assert_response :success
      get admin_login_history_path
      assert_response :success
      assert_equal 1, LoginHistoryAccessEvent.where(actor: admin, action: "view").count, "access is still audited"
    end
  end
end
