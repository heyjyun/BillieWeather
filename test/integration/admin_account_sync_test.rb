require "test_helper"
require "support/admin_test_helpers"
require "support/community_support_helpers"

# Support Admin → Account Data Sync (docs/infrastructure/ACCOUNT_DATA_SYNC.md). Gated by the same
# administrator rule as every other admin surface (User#developer?, no second factor): an ordinary
# signed-in session whose finance_owner_uid is listed in BILLIE_ADMIN_OWNER_IDS. This test exercises
# the controller boundary and a full export → preview → apply → rollback round trip over real HTTP
# requests. There is only one local test database, so "development" and "production" are the same
# connection playing both roles in turn via `as_environment`, exactly as two real deployments would
# each hold only their own half of the transfer keys.
class AdminAccountSyncTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include AdminTestHelpers
  include CommunitySupportHelpers

  DEV_KEY = OpenSSL::PKey::RSA.generate(3072)
  PROD_KEY = OpenSSL::PKey::RSA.generate(3072)
  ENV_CONFIG = {
    "development" => {target_id: "sync-http-test-dev", own: DEV_KEY, peer_public: PROD_KEY.public_key},
    "production" => {target_id: "sync-http-test-prod", own: PROD_KEY, peer_public: DEV_KEY.public_key}
  }.freeze

  setup do
    @admin = create(:onboarded_user, usage_region: "US")
    @person = create(:onboarded_user, usage_region: "US")
    grant_admin!(@admin)
    @official = create(:onboarded_user, usage_region: "US", email: "support@billieweather.com")
    @merchant = Finance::Merchant.create!(user: @official, name: "Original Merchant")
    connection.execute("CREATE SCHEMA IF NOT EXISTS billie_release")
    connection.execute("CREATE TABLE IF NOT EXISTS billie_release.target (singleton boolean, target_id text, environment text)")
  end

  teardown { connection.execute("DROP SCHEMA IF EXISTS billie_release CASCADE") }

  def connection = ActiveRecord::Base.connection

  def as_environment(name, &block)
    config = ENV_CONFIG.fetch(name)
    connection.execute("DELETE FROM billie_release.target")
    connection.execute("INSERT INTO billie_release.target (singleton, target_id, environment) VALUES " \
      "(true, #{connection.quote(config[:target_id])}, #{connection.quote(name)})")
    with_env("BILLIE_DB_ENV" => name, "BILLIE_DB_TARGET_ID" => config[:target_id],
      "BILLIE_SYNC_PRIVATE_KEY" => config[:own].to_pem, "BILLIE_SYNC_PEER_PUBLIC_KEY" => config[:peer_public].to_pem, &block)
  end

  test "signed-out visitors and ordinary accounts get the standard admin-boundary refusal for every page and action" do
    # Signed-out visitors hit Devise's authenticate_user! first (redirect to sign in), matching the
    # boundary every other admin surface uses (see AdminRoutesAccessTest).
    get admin_account_sync_path
    assert_includes [302, 401, 404], response.status
    post export_admin_account_sync_path, params: {account: "support@billieweather.com", groups: ["merchants"]}
    assert_includes [302, 401, 404], response.status

    sign_in @person
    get admin_account_sync_path
    assert_response :not_found
    post export_admin_account_sync_path, params: {account: "support@billieweather.com", groups: ["merchants"]}
    assert_response :not_found
    get run_admin_account_sync_path(id: SecureRandom.uuid)
    assert_response :not_found
    post apply_admin_account_sync_path(id: SecureRandom.uuid)
    assert_response :not_found
    post rollback_admin_account_sync_path(id: SecureRandom.uuid)
    assert_response :not_found
  end

  test "the admin home page links to Account Data Sync only for administrators" do
    sign_in @person
    get admin_root_path
    assert_response :not_found

    sign_in @admin
    with_env("BILLIE_ADMIN_OWNER_IDS" => @admin.finance_owner_uid) do
      get admin_root_path
      assert_response :success
      assert_select "a[href='#{admin_account_sync_path}']"
    end
  end

  test "an administrator can export, preview, apply and roll back a transfer end to end" do
    blob = as_environment("development") do
      sign_in @admin
      post export_admin_account_sync_path, params: {account: "support@billieweather.com", groups: ["merchants"]}
      assert_response :success
      response.body
    end

    @merchant.update!(name: "Destination Original")

    run = as_environment("production") do
      sign_in @admin
      get admin_account_sync_path
      assert_response :success
      assert_select "form[action='#{export_admin_account_sync_path}']"

      file = upload_file(blob, filename: "transfer.bwsync", content_type: "application/octet-stream")
      post preview_admin_account_sync_path, params: {archive: file, mode: "merge"}
      assert_response :see_other
      run = OfficialAccountSyncRun.order(:created_at).last
      assert_redirected_to run_admin_account_sync_path(run)
      follow_redirect!
      assert_response :success
      assert_select "table"
      run
    end

    as_environment("production") do
      sign_in @admin
      post apply_admin_account_sync_path(run)
      assert_response :see_other
      follow_redirect!
      assert_response :success
      assert_equal "Original Merchant", @merchant.reload.name

      post rollback_admin_account_sync_path(run)
      assert_response :see_other
      follow_redirect!
      assert_response :success
      assert_equal "Destination Original", @merchant.reload.name
    end
  end

  test "an invalid upload is refused without applying anything" do
    sign_in @admin
    as_environment("production") do
      file = upload_file("not a real archive", filename: "transfer.bwsync", content_type: "application/octet-stream")
      post preview_admin_account_sync_path, params: {archive: file, mode: "merge"}
      assert_response :unprocessable_entity
      assert_equal 0, OfficialAccountSyncRun.count
    end
  end
end
