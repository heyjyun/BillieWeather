require "test_helper"
require "support/admin_test_helpers"
require "support/community_support_helpers"

# Official account business data transfers (docs/infrastructure/ACCOUNT_DATA_SYNC.md): an admin-only tool
# that exports a sealed, signed archive of one official account's portable ledger from the current
# environment, and on the other side previews, applies and (once) rolls back the transfer against the
# other environment's own database. There is only one local test database, so "development" and
# "production" here are the same Postgres connection playing both roles in turn: `as_environment` swaps
# the `billie_release.target` marker row and the RSA keys between calls, exactly like two real
# environments would each configure their own `BILLIE_SYNC_PRIVATE_KEY` / `BILLIE_SYNC_PEER_PUBLIC_KEY`.
class OfficialAccountSyncTest < ActiveSupport::TestCase
  include AdminTestHelpers
  include CommunitySupportHelpers

  Workflow = OfficialAccountSync::Workflow
  Refused = OfficialAccountSync::Refused

  # Generated once for the whole run: independent 3072-bit keys for each side of the transfer.
  DEV_KEY = OpenSSL::PKey::RSA.generate(3072)
  PROD_KEY = OpenSSL::PKey::RSA.generate(3072)
  ENV_CONFIG = {
    "development" => {target_id: "sync-test-dev-target", own: DEV_KEY, peer_public: PROD_KEY.public_key},
    "production" => {target_id: "sync-test-prod-target", own: PROD_KEY, peer_public: DEV_KEY.public_key}
  }.freeze

  setup do
    @admin = create(:onboarded_user, usage_region: "US")
    @other_admin = create(:onboarded_user, usage_region: "US")
    @person = create(:onboarded_user, usage_region: "US")
    grant_admin!(@admin, @other_admin)
    @official = create(:onboarded_user, usage_region: "US", email: "noreply@billieweather.com")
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

  def export_merchant_blob
    as_environment("development") { Workflow.new(@admin).export("noreply@billieweather.com", ["merchants"]) }
  end

  # --- Admin boundary -------------------------------------------------------------------------

  test "a non-administrator cannot start a workflow, inside or outside a verified environment" do
    assert_raises(Refused) { Workflow.new(@person) }
    as_environment("development") do
      error = assert_raises(Refused) { Workflow.new(@person) }
      assert_match "Administrator access", error.message
    end
  end

  test "the workflow refuses to run without a verified release environment" do
    error = assert_raises(Refused) { Workflow.new(@admin) }
    assert_match "verified release database", error.message
  end

  # --- Export -----------------------------------------------------------------------------------

  test "export seals the selected dataset, signs it and records an exported run" do
    blob = export_merchant_blob
    envelope = JSON.parse(blob)
    assert_equal 3, envelope.size
    assert envelope.all? { |item| item.is_a?(String) }

    run = OfficialAccountSyncRun.order(:created_at).last
    assert_equal "exported", run.status
    assert_equal "development", run.source
    assert_equal "production", run.destination
    assert_equal "noreply@billieweather.com", run.account_email
    assert_equal @official.id, run.account_id
    assert_equal @admin.id, run.actor_id
    assert_equal({"merchants" => 1}, run.summary)
  end

  test "an unrecognized dataset name is refused before anything is read" do
    as_environment("development") do
      error = assert_raises(Refused) { Workflow.new(@admin).export("noreply@billieweather.com", ["not_a_real_group"]) }
      assert_match "recognized dataset", error.message
    end
  end

  test "credential-like values block export rather than leaving the account" do
    Finance::Merchant.create!(user: @official, name: "Token Co", note: "Bearer abcdefghijklmnopqrstuvwxyz0123456789")
    as_environment("development") do
      error = assert_raises(Refused) { Workflow.new(@admin).export("noreply@billieweather.com", ["merchants"]) }
      assert_match "Credential-like material", error.message
    end
  end

  # --- Preview ------------------------------------------------------------------------------

  test "preview computes field-level differences, digests the destination and seals the result at rest" do
    blob = export_merchant_blob
    @merchant.update!(name: "Destination Original")

    run = as_environment("production") { Workflow.new(@admin).preview(blob, "merge") }

    assert_equal "preview", run.status
    assert_equal @admin.id, run.actor_id
    assert_equal "production", run.destination
    assert_equal "development", run.source
    assert_equal({"merchants" => {"create" => 0, "update" => 1, "delete" => 0}}, run.summary)
    assert_not_nil run.before_digest

    contents = run.contents
    detail = contents.fetch("details").find { |item| item.fetch("group") == "merchants" }
    assert_equal "update", detail.fetch("action")
    assert_equal ["Destination Original", "Original Merchant"], detail.fetch("fields").fetch("name")

    raw = connection.select_value("SELECT sealed_data FROM official_account_sync_runs WHERE id = #{connection.quote(run.id)}")
    refute_includes raw, "Original Merchant"
    refute_includes raw, "Destination Original"
  end

  test "an invalid transfer mode is refused" do
    blob = export_merchant_blob
    as_environment("production") do
      error = assert_raises(Refused) { Workflow.new(@admin).preview(blob, "delete_everything") }
      assert_match "transfer mode", error.message
    end
  end

  # --- Apply --------------------------------------------------------------------------------

  test "apply makes the described change, only to the preview's own author, and only once" do
    blob = export_merchant_blob
    @merchant.update!(name: "Destination Original")
    run = as_environment("production") { Workflow.new(@admin).preview(blob, "merge") }

    as_environment("production") do
      wrong_actor = assert_raises(Refused) { Workflow.new(@other_admin).apply(run.id) }
      assert_match "your own preview", wrong_actor.message
      assert_equal "Destination Original", @merchant.reload.name

      applied = Workflow.new(@admin).apply(run.id)
      assert_equal "applied", applied.status
      assert_not_nil applied.applied_at
      assert_not_nil applied.after_digest
      assert_equal "Original Merchant", @merchant.reload.name

      duplicate = assert_raises(Refused) { Workflow.new(@admin).apply(run.id) }
      assert_match "unavailable", duplicate.message
      assert_equal "Original Merchant", @merchant.reload.name, "a rejected duplicate apply must not touch the data again"
    end
  end

  test "apply is refused once the preview has expired" do
    blob = export_merchant_blob
    @merchant.update!(name: "Destination Original")
    run = as_environment("production") { Workflow.new(@admin).preview(blob, "merge") }

    travel 31.minutes do
      as_environment("production") do
        error = assert_raises(Refused) { Workflow.new(@admin).apply(run.id) }
        assert_match "expired", error.message
      end
    end
    assert_equal "Destination Original", @merchant.reload.name
  end

  test "apply is refused if the destination changed after the preview was taken" do
    blob = export_merchant_blob
    @merchant.update!(name: "Destination Original")
    run = as_environment("production") { Workflow.new(@admin).preview(blob, "merge") }
    @merchant.update!(note: "changed after the preview")

    as_environment("production") do
      error = assert_raises(Refused) { Workflow.new(@admin).apply(run.id) }
      assert_match "destination changed", error.message
    end
    assert_equal "changed after the preview", @merchant.reload.note
  end

  test "apply is refused for a run that belongs to a different environment pairing" do
    blob = export_merchant_blob
    run = as_environment("production") { Workflow.new(@admin).preview(blob, "merge") }

    as_environment("development") do
      error = assert_raises(Refused) { Workflow.new(@admin).apply(run.id) }
      assert_match "unavailable", error.message
    end
  end

  test "replace mode removes destination-only records that merge would have kept" do
    blob = export_merchant_blob
    @merchant.update!(name: "Destination Original")
    extra = Finance::Merchant.create!(user: @official, name: "Destination Only")

    merge_run = as_environment("production") { Workflow.new(@admin).preview(blob, "merge") }
    assert_equal({"merchants" => {"create" => 0, "update" => 1, "delete" => 0}}, merge_run.summary)

    replace_run = as_environment("production") { Workflow.new(@admin).preview(blob, "replace") }
    assert_equal({"merchants" => {"create" => 0, "update" => 1, "delete" => 1}}, replace_run.summary)

    as_environment("production") { Workflow.new(@admin).apply(replace_run.id) }
    assert_equal "Original Merchant", @merchant.reload.name
    refute Finance::Merchant.exists?(extra.id)
  end

  # --- Rollback -----------------------------------------------------------------------------

  test "rollback restores the destination from its own encrypted backup and can run only once" do
    blob = export_merchant_blob
    @merchant.update!(name: "Destination Original")
    run = as_environment("production") { Workflow.new(@admin).preview(blob, "merge") }
    as_environment("production") { Workflow.new(@admin).apply(run.id) }
    assert_equal "Original Merchant", @merchant.reload.name

    as_environment("production") do
      rolled_back = Workflow.new(@other_admin).rollback(run.id)
      assert_equal "rolled_back", rolled_back.status
      assert_equal @other_admin.id, rolled_back.rollback_actor_id
      assert_not_nil rolled_back.rolled_back_at
      assert_equal "Destination Original", @merchant.reload.name

      error = assert_raises(Refused) { Workflow.new(@admin).rollback(run.id) }
      assert_match "unavailable", error.message
      assert_equal "Destination Original", @merchant.reload.name
    end
  end

  test "rollback is refused if the destination no longer matches the applied snapshot" do
    blob = export_merchant_blob
    @merchant.update!(name: "Destination Original")
    run = as_environment("production") { Workflow.new(@admin).preview(blob, "merge") }
    as_environment("production") { Workflow.new(@admin).apply(run.id) }
    @merchant.update!(note: "edited again after apply")

    as_environment("production") do
      error = assert_raises(Refused) { Workflow.new(@admin).rollback(run.id) }
      assert_match "destination changed", error.message
    end
  end

  test "rollback cannot run before the transfer has been applied" do
    blob = export_merchant_blob
    @merchant.update!(name: "Destination Original")
    run = as_environment("production") { Workflow.new(@admin).preview(blob, "merge") }

    as_environment("production") do
      error = assert_raises(Refused) { Workflow.new(@admin).rollback(run.id) }
      assert_match "unavailable", error.message
    end
  end
end
