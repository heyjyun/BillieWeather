require "test_helper"

# The account deletion lifecycle beyond the Rails rows that cascade (2026-12-01 takeover, Phase 5):
# API credentials that name their owner only by id are revoked with the account, other people's
# credentials stay, a failure deletes nothing, and the audit line carries the id but no email.
class AccountDeletionTest < ActiveSupport::TestCase
  PASSWORD = "Gr33nCloud!Rain&2026"

  setup do
    @user = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    @other = create(:onboarded_user)
    # The application belongs to the other person's team, so only token ownership links it to @user.
    @application = create(:platform_application, team: @other.teams.sole)
    @own_token = create(:platform_access_token, application: @application, resource_owner_id: @user.id)
    @other_token = create(:platform_access_token, application: @application, resource_owner_id: @other.id)
    @own_grant = Doorkeeper.config.access_grant_model.create!(application: @application, resource_owner_id: @user.id,
      redirect_uri: "urn:ietf:wg:oauth:2.0:oob", expires_in: 600, scopes: "read")
    @other_grant = Doorkeeper.config.access_grant_model.create!(application: @application, resource_owner_id: @other.id,
      redirect_uri: "urn:ietf:wg:oauth:2.0:oob", expires_in: 600, scopes: "read")
  end

  def deletion(user = @user) = AccountDeletion.new(user, password: PASSWORD, confirmation: user.email)

  test "deleting an account revokes its OAuth tokens and grants and keeps everyone else's" do
    assert deletion.call, deletion.error
    refute User.exists?(@user.id)
    refute Doorkeeper.config.access_token_model.exists?(@own_token.id)
    refute Doorkeeper.config.access_grant_model.exists?(@own_grant.id)
    assert Doorkeeper.config.access_token_model.exists?(@other_token.id)
    assert Doorkeeper.config.access_grant_model.exists?(@other_grant.id)
    assert Platform::Application.exists?(@application.id)
    assert User.exists?(@other.id)
  end

  test "a failure after revocation rolls everything back, credentials included" do
    User.define_method(:destroy!) { raise ActiveRecord::StatementInvalid, "synthetic failure" }
    service = deletion
    refute service.call
    assert_equal I18n.t("billie.privacy.account.failed"), service.error
    assert User.exists?(@user.id)
    assert Doorkeeper.config.access_token_model.exists?(@own_token.id)
    assert Doorkeeper.config.access_grant_model.exists?(@own_grant.id)
  ensure
    User.send(:remove_method, :destroy!) if User.method_defined?(:destroy!, false)
  end

  test "the audit line names the deleted id and never the email" do
    io = StringIO.new
    previous = Rails.logger
    Rails.logger = ActiveSupport::Logger.new(io)
    assert deletion.call, deletion.error
    assert_includes io.string, "account_deletion completed user_id=#{@user.id}"
    refute_includes io.string, @user.email
  ensure
    Rails.logger = previous
  end

  test "a refused deletion leaves credentials alone" do
    attempts = @user.failed_attempts
    refute AccountDeletion.new(@user, password: "wrong-password", confirmation: @user.email).call
    assert_equal attempts + 1, @user.reload.failed_attempts
    assert Doorkeeper.config.access_token_model.exists?(@own_token.id)
    assert Doorkeeper.config.access_grant_model.exists?(@own_grant.id)
  end
end
