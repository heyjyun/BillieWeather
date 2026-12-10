# "Confirm with Google" for an irreversible action (RecentAuthentication,
# docs/architecture/account-reauthentication.md).
#
# The Settings page posts to the ordinary Google sign-in start with ?reauth=<purpose>. OmniAuth keeps the request
# parameters of that (CSRF-protected) POST and hands them back with the verified identity in `omniauth.params`,
# so the purpose never travels through Google or a URL the callback trusts. When the person is signed in and the
# verified Google identity is the one linked to that same account, the confirmation is recorded on this browser's
# session (user_sessions.reauth_*) for RecentAuthentication::WINDOW and can be used once, for that purpose only.
# Nobody is signed in or switched here, no account is created or linked, and any other outcome records nothing.
module GoogleReauthentication
  extend ActiveSupport::Concern

  private

  def google_reauthentication_purpose
    purpose = request.env["omniauth.params"].try(:[], "reauth")
    purpose if purpose.is_a?(String) && RecentAuthentication::PURPOSES.include?(purpose)
  end

  def google_reauthentication_requested? = user_signed_in? && google_reauthentication_purpose.present?

  # `auth` comes only from a verified source (see GoogleSignInCompletion#complete_google_sign_in).
  def complete_google_reauthentication(auth)
    user = current_user
    session.delete(:pending_google_identity)
    session.delete(:pending_google_signup)
    return refuse_google_reauthentication(user, "google_unavailable") unless GoogleSignIn.configured?
    web_session = UserWebSession.current(warden)
    return refuse_google_reauthentication(user, "session_unavailable") unless web_session

    # The same identity checks as sign-in, with sign-up and linking off.
    verified = GoogleSignIn.new(auth: auth, current_user: user, allow_signup: false, create_team: false).call
    unless verified.id == user.id && RecentAuthentication.same_identity?(user, auth["uid"])
      return refuse_google_reauthentication(user, "identity_mismatch")
    end
    recorded = RecentAuthentication.google_verified!(web_session, user: user, google_uid: auth["uid"], purpose: google_reauthentication_purpose)
    return refuse_google_reauthentication(user, "session_unavailable") unless recorded

    LoginEvents::Recorder.record(request: request, user: user, status: "success", method: "google_reauth", session_id: web_session.id)
    redirect_to settings_anchor_path("settings-privacy"), status: :see_other,
      notice: t("billie.reauth.google_confirmed", minutes: RecentAuthentication::WINDOW.in_minutes.to_i)
  rescue GoogleSignIn::Error
    # Another Google account, an unlinked one, or one that would start a sign-up: none of them is this account.
    refuse_google_reauthentication(user, "identity_mismatch")
  end

  def refuse_google_reauthentication(user, reason)
    LoginEvents::Recorder.failure(request: request, user: user, method: "google_reauth", reason: reason)
    message = reason == "identity_mismatch" ? "google_mismatch" : reason
    redirect_to settings_anchor_path("settings-privacy"), status: :see_other, alert: t("billie.reauth.#{message}")
  end
end
