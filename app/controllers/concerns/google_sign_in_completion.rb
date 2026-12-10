# The single place that turns a verified Google identity into a signed-in BillieWeather session.
# Shared by the OmniAuth redirect callback (google_oauth2) and the One Tap / FedCM endpoint, so both
# entry points branch identically: linked account, link-required (password first), region-required
# (new account), errors, invitations and the welcome email.
module GoogleSignInCompletion
  extend ActiveSupport::Concern
  # "Confirm with Google" before an irreversible action: the same verified identity, but nobody is signed in.
  include GoogleReauthentication

  private

  # `auth` is the OmniAuth-shaped Hash: {"provider", "uid", "info" => {"email"}, "extra" => {"id_info"}}.
  # It must come only from a verified source (the OmniAuth strategy or GoogleIdTokenVerifier).
  def complete_google_sign_in(auth)
    return complete_google_reauthentication(auth) if google_reauthentication_requested?
    session.delete(:pending_google_identity)
    session.delete(:pending_google_signup)
    service = GoogleSignIn.new(auth: auth, current_user: current_user,
      allow_signup: show_sign_up_options? && PublicRegistration.allowed?(invitation_uuid: session[:invitation_uuid], email: auth.dig("info", "email").to_s), create_team: session[:invitation_uuid].blank?)
    user = service.call
    sign_in(:user, user, event: :authentication)
    accept_outstanding_google_invitation
    user.create_default_team unless user.teams.exists?
    deliver_google_welcome_email(user) if service.created
    redirect_to after_sign_in_path_for(user), status: :see_other, flash: {login_toast: t("billie.auth.google_signed_in")}
  rescue GoogleSignIn::RegionRequired => error
    session[:pending_google_signup] = error.identity
    redirect_to new_google_region_path, status: :see_other
  rescue GoogleSignIn::LinkRequired => error
    session[:pending_google_identity] = error.identity
    redirect_to new_user_session_path, status: :see_other, notice: error.message
  rescue GoogleSignIn::Error => error
    redirect_to new_user_session_path, status: :see_other, alert: error.message
  end

  # The welcome email is optional. Production runs Active Job inline, so a delivery failure of any kind
  # (Postmark down or unconfigured, SMTP, rendering) would otherwise surface inside this request after the
  # account was created and signed in. Log only the error class: no address, token or message text.
  def deliver_google_welcome_email(user)
    user.send_welcome_email
  rescue => error
    Rails.logger.warn("[google_sign_in] optional welcome email failed: #{error.class.name}")
    nil
  end

  # Same behaviour as Bullet Train's handle_outstanding_invitation, available to any controller.
  def accept_outstanding_google_invitation
    uuid = session[:invitation_uuid]
    return if uuid.blank?

    Invitation.find_by_uuid(uuid)&.accept_for(current_user)
    session.delete(:invitation_uuid)
  end
end
