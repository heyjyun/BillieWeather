# "Delete my account". Bullet Train ships no user self-deletion workflow (its
# Account::UsersController has no destroy action), so this sits behind Devise's own
# DELETE /users endpoint (RegistrationsController#destroy) and adds what that endpoint lacks:
# - explicit confirmation: the typed email, plus a recent proof of one of the account's sign-in methods
#   (RecentAuthentication: the current password, or a fresh Google confirmation for accounts with Google),
# - a refusal when the person shares a team with anyone else, so shared team data is never
#   deleted on one member's say-so,
# - removal of the person's own one-member teams, which Bullet Train would otherwise leave
#   behind with no members.
# Everything happens in one transaction; on any failure nothing is deleted.
class AccountDeletion
  attr_reader :error

  PURPOSE = "account_deletion"

  # `user_session` is the website session making the request: a Google confirmation is recorded on it.
  def initialize(user, password: nil, confirmation: nil, user_session: nil)
    @user = user
    @confirmation = confirmation.to_s
    @reauthentication = RecentAuthentication::Check.new(user, purpose: PURPOSE, password: password, user_session: user_session)
  end

  # What the form offers; see RecentAuthentication for the rule.
  attr_reader :reauthentication

  def shared_teams
    Team.joins(:memberships).where(memberships: {user_id: @user.id}).distinct.select do |team|
      Membership.where(team_id: team.id).where.not(user_id: nil).where.not(user_id: @user.id).exists?
    end
  end

  def blockers
    list = shared_teams.map { |team| I18n.t("billie.privacy.account.shared_team", team: team.name) }
    if @user.respond_to?(:oauth_stripe_accounts) && @user.oauth_stripe_accounts.exists?
      list << I18n.t("billie.privacy.account.connected_integrations")
    end
    list << I18n.t("billie.privacy.account.platform_agent") if @user.platform_agent_of_id.present?
    list
  end

  def call
    return fail_with(I18n.t("billie.privacy.confirmation_mismatch")) unless confirmed_email?
    return fail_with(I18n.t("billie.reauth.#{@reauthentication.error}")) unless @reauthentication.pass?
    blocked = blockers
    return fail_with(blocked.to_sentence) if blocked.any?

    ActiveRecord::Base.transaction do
      @user.lock!
      # Re-check under the lock: someone may have joined a team since the page was loaded.
      raise ActiveRecord::Rollback if shared_teams.any?
      Finance::DataDeletion.new(user: @user).delete_records!
      revoke_api_credentials!
      own_team_ids = Membership.where(user_id: @user.id).pluck(:team_id).uniq
      Team.where(id: own_team_ids).find_each do |team|
        # Pending invitations and invitation lists of a one-member team were made by this person.
        # Bullet Train's Team does not remove them itself and their foreign keys block the team.
        Membership.where(team_id: team.id).update_all(invitation_id: nil)
        Invitation.where(team_id: team.id).delete_all
        Account::Onboarding::InvitationList.where(team_id: team.id).delete_all
        team.destroy!
      end
      # Feedback reports go with the account (config/data_lifecycle.yml). Their rows would also go by ON DELETE
      # CASCADE, but that skips Feedback::Report's before_destroy, which erases the attached files and leaves a
      # content-free tombstone: without this the files stay in private storage (WS10).
      Feedback::Report.where(user_id: @user.id).find_each(&:destroy!)
      @user.reload.destroy!
      @deleted = true
    end
    return fail_with(I18n.t("billie.privacy.account.shared_team_generic")) unless @deleted

    Finance::DataDeletion.clear_cached_forecasts(@user.id)
    # Pages of this account that are still open elsewhere stop receiving live updates now.
    UserSession.disconnect_live_updates(@user)
    # The audit trail of a self-service deletion: the internal id and time only, no email or name.
    # Identity's own records for this id (email verification, confirmed registration, Google flow) are
    # erased by its scheduled retention job (docs/operations/SCHEDULED_JOBS.md), which keys on the id.
    Rails.logger.info("account_deletion completed user_id=#{@user.id}")
    true
  rescue ActiveRecord::ActiveRecordError => exception
    Rails.logger.error("Account deletion failed for user #{@user.id}: #{exception.class}")
    fail_with(I18n.t("billie.privacy.account.failed"))
  end

  private

  # OAuth tokens and grants name their owner only by id (no foreign key), so destroying the user leaves
  # them behind. Ids are never reused, but a credential must not outlive its account.
  def revoke_api_credentials!
    [Doorkeeper.config.access_token_model, Doorkeeper.config.access_grant_model].each do |model|
      model.where(resource_owner_id: @user.id).delete_all
    end
  end

  def confirmed_email?
    @confirmation.strip.casecmp?(@user.email.to_s)
  end

  def fail_with(message)
    @error = message
    false
  end
end
