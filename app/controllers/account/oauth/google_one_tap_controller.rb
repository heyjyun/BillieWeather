# POST /users/auth/google_one_tap
#
# Receives the ID token (`credential`) that Google Identity Services One Tap / FedCM hands to
# public/billie-google-one-tap.js, which submits it in an ordinary form POST together with the Rails
# authenticity token. The token is verified here (GoogleIdTokenVerifier: JWKS signature, iss, aud,
# exp/iat, email_verified, and the per-session nonce issued with the sign-in page). Only verified
# claims are used; no identity field is ever read from the request parameters.
#
# CSRF: the Rails authenticity token (protect_from_forgery, verified before anything else) plus the
# nonce bound to this browser session. Google's g_csrf_token double-submit cookie only exists in the
# login_uri redirect mode, which is not used.
class Account::Oauth::GoogleOneTapController < ApplicationController
  include GoogleSignInCompletion

  NONCE_SESSION_KEY = :google_one_tap_nonce

  # Same budget as the API password sign-in endpoint.
  rate_limit to: 10, within: 1.minute, by: -> { request.remote_ip }, only: :create,
    with: -> { redirect_to new_user_session_path, status: :see_other, alert: t("billie.auth.google_rate_limited") }

  rescue_from ActionController::InvalidAuthenticityToken, with: :restart_sign_in
  after_action :prevent_caching

  def create
    nonce = session.delete(NONCE_SESSION_KEY)
    unless GoogleSignIn.configured?
      return redirect_to new_user_session_path, status: :see_other, alert: t("billie.auth.google_service_unavailable")
    end

    claims = GoogleIdTokenVerifier.verify!(params[:credential], client_id: ENV["GOOGLE_CLIENT_ID"], nonce: nonce)
    complete_google_sign_in(GoogleIdTokenVerifier.auth_hash(claims))
  rescue GoogleIdTokenVerifier::InvalidToken => error
    # The reason is safe to log (never the token itself); the visitor sees a generic message.
    Rails.logger.info("[google_one_tap] rejected: #{error.message}")
    redirect_to new_user_session_path, status: :see_other, alert: t("billie.auth.google_unverified_identity")
  end

  private

  def restart_sign_in(_error)
    prevent_caching
    # CSRF verification runs before set_locale; use only visitor preferences, never current_user.
    locale = [cookies.signed[:billie_locale], browser_locale, I18n.default_locale.to_s]
      .find { |value| value.is_a?(String) && I18n.available_locales.include?(value.to_sym) }
    flash[:alert] = I18n.t("billie.auth.page_expired", locale: locale)
    redirect_to new_user_session_path, status: :see_other
  end

  def prevent_caching
    response.headers["Cache-Control"] = "no-store, private"
  end
end
