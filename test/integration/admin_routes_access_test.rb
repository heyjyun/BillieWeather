require "test_helper"
require "support/community_support_helpers"

# One administrator rule for every admin surface (owner policy 2026-12-01, final; User#developer?): an ordinary
# signed-in session of an account whose finance_owner_uid is in BILLIE_ADMIN_OWNER_IDS. No second factor.
# Signed-out visitors and ordinary accounts never reach any of them.
class AdminRoutesAccessTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include CommunitySupportHelpers

  SURFACES = {
    "Support Admin" => "/supportadmin",
    "Login History" => "/supportadmin/login-history",
    "Login History export" => "/supportadmin/login-history/export",
    "Sidekiq" => "/developers/sidekiq"
  }.freeze

  def surfaces
    paths = SURFACES.dup
    paths["Avo"] = Avo.configuration.root_path if defined?(Avo::Engine)
    paths
  end

  setup do
    @admin = create(:onboarded_user, usage_region: "US")
    @person = create(:onboarded_user, usage_region: "US")
    refute @admin.otp_required_for_login
  end

  test "signed-out visitors and ordinary accounts reach no admin surface" do
    with_env("BILLIE_ADMIN_OWNER_IDS" => @admin.finance_owner_uid) do
      surfaces.each do |name, path|
        get path
        assert_includes [302, 401, 404], response.status, "#{name} signed out"
        refute_equal 200, response.status, name
      end
      sign_in @person
      surfaces.each do |name, path|
        get path
        assert_includes [302, 404], response.status, "#{name} as an ordinary account"
        refute_equal 200, response.status, name
      end
    end
  end

  test "a listed administrator reaches every admin surface with a normal session" do
    with_env("BILLIE_ADMIN_OWNER_IDS" => @admin.finance_owner_uid) do
      sign_in @admin
      surfaces.each do |name, path|
        get path
        follow_redirect! while response.redirect? && response.location.to_s.include?(path)
        assert_response :success, name
      end
    end
  end

  test "being the official address is not enough" do
    @person.update_columns(email: "admin@billieweather.com")
    with_env("BILLIE_ADMIN_OWNER_IDS" => @admin.finance_owner_uid) do
      sign_in @person
      get "/supportadmin"
      assert_response :not_found
    end
  end
end
