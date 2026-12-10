# What the Settings dialogs offer as proof before an irreversible action (RecentAuthentication::Check).
module ReauthenticationHelper
  # Google can confirm only where Google sign-in works on this server.
  def reauthentication_google_available?(check)
    check.google_offered? && google_sign_in_enabled?
  end

  # Shown when the password is known to be the person's own, and whenever Google cannot be used: the server
  # accepts a correct password for every account.
  def reauthentication_password_field?(check)
    return false if check.exempt?
    check.password_offered? || !reauthentication_google_available?(check)
  end

  # Required unless Google is another way through.
  def reauthentication_password_required?(check)
    !reauthentication_google_available?(check)
  end
end
