class Account::InvitationsController < Account::ApplicationController
  include Account::Invitations::ControllerBase

  # The invitation email is not sent while mail is unavailable (Private Beta suspension, missing Postmark
  # configuration); say so instead of "invitation sent". While registration is closed, an inviter who is not an
  # administrator is also told when the address has no account yet (it cannot register through their invitation).
  # Team invitations to existing accounts are never blocked. The invitation uuid is never shown here.
  after_action :explain_unsent_invitation, only: :create

  private

  def explain_unsent_invitation
    return unless response.redirect? && @invitation&.persisted?
    if PublicRegistration.closed? && !current_user.developer? &&
        !User.where("lower(email) = ?", @invitation.email.to_s.strip.downcase).exists?
      flash[:notice] = t("billie.invitation_notices.needs_trial_account")
    elsif !MailDeliveryState.available?
      flash[:notice] = t("billie.invitation_notices.mail_unavailable")
    end
  end

  def permitted_membership_fields
    # We render app/views/account/memberships/_attributes.html.erb on the Invitation form
    # so by default we permit all of the fields that the MembershipController permits. If
    # you want more control you can remove the following line and then return an array of
    # membership attributes that you want to allow at the time of iniviation. For example:
    # [ :description ]
    Account::MembershipsController.new.send(:permitted_fields)
  end
end
