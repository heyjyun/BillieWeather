# Public self-registration switch (owner instruction 2026-12-05: private beta, invitation only).
#
# BILLIE_PUBLIC_REGISTRATION=closed closes every way to create an account yourself on the website: the
# sign-up page (/users/sign_up shows "Public registration is temporarily closed"), Devise POST /users, and
# Google sign-up (OmniAuth redirect, One Tap and the nickname/region completion step). Unset or "open" keeps
# them open, so the change is reversible by configuration alone. Any other value counts as closed.
#
# Not affected: existing accounts and every sign-in method, password reset, administrators, addressed team
# invitations (the invited address may still register), and billie:accounts:provision. Identity
# (services/identity-api) has its own switch, REGISTRATION_ENABLED=false; Production sets both from the one
# `public_registration` deploy setting (ops/cloud-run/deploy_prod.py, ops/production-features.json).
module PublicRegistration
  TRIAL_EMAIL = "yzhou63@chicagobooth.edu"
  TRIAL_REQUEST_URL = "mailto:#{TRIAL_EMAIL}?subject=BillieWeather%20Trial%20Account%20Request"

  def self.open?
    value = ENV["BILLIE_PUBLIC_REGISTRATION"].to_s.strip.downcase
    value.empty? || value == "open"
  end

  def self.closed?
    !open?
  end

  # While closed, an invitation admits a NEW account only if an administrator issued it (owner policy
  # 2026-12-05: ordinary trial users must not grow the beta by inviting). It must also still exist and be
  # unaccepted (acceptance destroys it), be younger than INVITATION_MAX_AGE, and name the registering address.
  # Existing accounts are unaffected: they may be invited to and accept any team invitation.
  INVITATION_MAX_AGE = 14.days

  # A new account may be created: registration is open, or the person holds an administrator-issued invitation.
  # When the address is known (Google sign-up, Devise create), it must be the address the invitation was sent to.
  def self.allowed?(invitation_uuid: nil, email: nil)
    return true if open?
    return false unless invitation_uuid.is_a?(String) && invitation_uuid.present?
    invitation = Invitation.find_by(uuid: invitation_uuid)
    return false unless admits_new_account?(invitation)
    email.nil? || (email.is_a?(String) && invitation.email.to_s.strip.casecmp?(email.strip))
  end

  def self.admits_new_account?(invitation)
    return false unless invitation&.persisted?
    return false if invitation.membership&.user_id.present?
    return false if invitation.created_at.nil? || invitation.created_at < INVITATION_MAX_AGE.ago
    inviter = invitation.from_membership&.user
    !inviter.nil? && inviter.developer?
  end
end
