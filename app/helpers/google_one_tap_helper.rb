module GoogleOneTapHelper
  # Set by SessionsController#destroy. The next sign-in page tells Google Identity Services to
  # forget its auto-select state (google.accounts.id.disableAutoSelect), so signing out never leads
  # to an instant automatic sign-in. One Tap is also initialised with auto_select: false.
  GOOGLE_SIGNED_OUT_COOKIE = :billie_google_signed_out

  def google_one_tap_enabled?
    google_sign_in_enabled? && !user_signed_in?
  end

  # Bound to this browser session and checked against the ID token's nonce claim.
  def google_one_tap_nonce
    session[:google_one_tap_nonce] ||= SecureRandom.urlsafe_base64(32)
  end

  def google_one_tap_after_sign_out?
    cookies.delete(GOOGLE_SIGNED_OUT_COOKIE).present?
  end
end
