class SessionsController < Devise::SessionsController
  include Sessions::ControllerBase

  layout "billie"
  # Bullet Train reads current_user in its callbacks. On a login POST that can
  # authenticate the password and rotate the CSRF token, so verify the form first.
  prepend_before_action :verify_authenticity_token, only: :create
  after_action :prevent_sign_in_caching, only: [:new, :create, :status, :two_factor, :verify_two_factor]
  before_action :leave_two_factor_step_when_signed_in, only: [:two_factor, :verify_two_factor]

  # How long a correct password keeps the separate code step open.
  TWO_FACTOR_STEP_TTL = 5.minutes
  after_action :remember_google_sign_out, only: :destroy
  rescue_from ActionController::InvalidAuthenticityToken, with: :restart_sign_in

  # A lost POST response may still have installed a valid session cookie.
  def status
    render json: {destination: (after_sign_in_path_for(current_user) if user_signed_in?)}
  end

  def create
    return if begin_two_factor_step

    super do |user|
      finish_sign_in(user)
      return render json: {destination: after_sign_in_path_for(user)} if interaction_request?
    end
  end

  # The separate verification-code step. Only reached after a correct password for an account that
  # has two-factor authentication turned on; the sign-in form itself never asks for a code.
  def two_factor
    return restart_two_factor unless pending_two_factor_user
    render :two_factor
  end

  def verify_two_factor
    user = pending_two_factor_user
    return restart_two_factor unless user

    code = params.dig(:user, :otp_attempt).to_s.gsub(/\s+/, "")
    valid = code.present? && (user.validate_and_consume_otp!(code) ||
      (user.respond_to?(:invalidate_otp_backup_code!) && user.invalidate_otp_backup_code!(code)))
    unless valid
      locked = record_failed_two_factor(user)
      LoginEvents::Recorder.failure(request: request, user: user, method: "password_two_factor",
        reason: locked ? "locked" : "invalid_two_factor_code")
      if locked
        session.delete(:pending_two_factor)
        return restart_two_factor(I18n.t("devise.failure.locked"))
      end
      flash.now[:alert] = t("billie.auth.two_factor_invalid")
      return render :two_factor, status: :unprocessable_entity
    end

    remember = session.delete(:pending_two_factor)["remember"]
    sign_in(resource_name, user)
    remember_me(user) if remember
    set_flash_message!(:notice, :signed_in)
    finish_sign_in(user)
    redirect_to after_sign_in_path_for(user), status: :see_other
  end

  private

  def finish_sign_in(user)
    identity = session.delete(:pending_google_identity)
    if identity && GoogleSignIn.connect_after_password_sign_in!(user: user, identity: identity)
      flash[:notice] = t("billie.auth.google_connected")
    end
    flash[:login_toast] = flash[:notice] if flash[:notice].present?
    flash.delete(:notice)
  end

  # A correct password for an active account that requires a code moves to the code step instead of
  # signing in. Everything else (wrong password, locked, no two-factor) goes through Devise unchanged.
  # The password is never stored: the step holds the account id, the password-hash salt (a later password
  # change ends the step) and a deadline, in the encrypted session cookie.
  def begin_two_factor_step
    session.delete(:pending_two_factor)

    credentials = params.fetch(resource_name, {})
    email = credentials[:email].to_s.strip.downcase
    password = credentials[:password].to_s
    return false if email.empty? || password.empty?

    user = User.find_for_database_authentication(email: email)
    return false unless user&.otp_required_for_login
    return false if user.access_locked? || !user.active_for_authentication?
    # Fail closed: an account that requires a code must never sign in with its password alone. Where this
    # deployment cannot verify codes (no encryption keys, so Devise has no two-factor strategy), refuse it.
    # A wrong password still goes through Devise, so it counts toward lockout and gets the usual message.
    unless two_factor_authentication_enabled?
      return false unless user.valid_password?(password)
      refuse_unavailable_two_factor
      return true
    end
    return false unless user.otp_secret.present? && user.valid_password?(password)

    session[:pending_two_factor] = {
      "user_id" => user.id, "salt" => user.authenticatable_salt,
      "remember" => ActiveModel::Type::Boolean.new.cast(credentials[:remember_me]) || false,
      "expires_at" => TWO_FACTOR_STEP_TTL.from_now.to_i
    }
    destination = users_two_factor_sign_in_path
    interaction_request? ? render(json: {destination: destination}) : redirect_to(destination, status: :see_other)
    true
  end

  def refuse_unavailable_two_factor
    Rails.logger.warn("Sign-in refused: two-factor account, but two-factor verification is not configured here")
    # Without two-factor support Devise's password-only strategy is active, and Bullet Train's callbacks
    # read current_user before this action, which already authenticated the password. End that session,
    # and lock Warden so rendering this page (which reads current_user again) cannot re-authenticate
    # from the posted password.
    sign_out(resource_name)
    LoginEvents::Recorder.refuse(request, "two_factor_unavailable")
    warden.lock!
    session.delete(:pending_two_factor)
    self.resource = resource_class.new(email: params.dig(resource_name, :email).to_s.strip)
    flash.now[:alert] = t("billie.auth.two_factor_unavailable")
    render :new, status: :unprocessable_entity
  end

  def pending_two_factor_user
    return unless two_factor_authentication_enabled?
    pending = session[:pending_two_factor]
    return unless pending.is_a?(Hash) && pending["expires_at"].to_i > Time.current.to_i

    user = User.find_by(id: pending["user_id"])
    return unless user&.otp_required_for_login && user.otp_secret.present?
    return unless ActiveSupport::SecurityUtils.secure_compare(user.authenticatable_salt.to_s, pending["salt"].to_s)
    return if user.access_locked? || !user.active_for_authentication?
    user
  end

  # A wrong code counts toward the same lockout as a wrong password (as in the app API).
  def record_failed_two_factor(user)
    user.increment_failed_attempts
    user.lock_access! if user.failed_attempts >= User.maximum_attempts && !user.access_locked?
    user.access_locked?
  end

  def restart_two_factor(message = t("billie.auth.two_factor_expired"))
    session.delete(:pending_two_factor)
    flash[:alert] = message
    redirect_to new_user_session_path, status: :see_other
  end

  def leave_two_factor_step_when_signed_in
    return unless user_signed_in?
    session.delete(:pending_two_factor)
    redirect_to after_sign_in_path_for(current_user), status: :see_other
  end

  def interaction_request?
    request.headers["X-Billie-Interaction"] == "sign-in"
  end

  def require_no_authentication
    assert_is_devise_resource!
    return unless is_navigational_format?

    # Use Devise's no-input strategies, including remember-me. Password authentication
    # belongs to create, after the CSRF check and the rest of the normal Devise lifecycle.
    strategies = devise_mapping.no_input_strategies
    existing = strategies.present? ? warden.authenticate?(*strategies, scope: resource_name) : warden.authenticated?(resource_name)
    return unless existing && (user = warden.user(resource_name))

    prevent_sign_in_caching
    destination = after_sign_in_path_for(user)
    interaction_request? ? render(json: {destination: destination}) : redirect_to(destination)
  end

  # "Switch account" signs out and returns to the sign-in page.
  def after_sign_out_path_for(resource_or_scope)
    params[:switch_account].present? ? new_user_session_path : super
  end

  # Read once by GoogleOneTapHelper on the next sign-in page: One Tap must not sign the person straight back in.
  def remember_google_sign_out
    cookies[GoogleOneTapHelper::GOOGLE_SIGNED_OUT_COOKIE] = {
      value: "1", expires: 1.day.from_now, httponly: true, same_site: :lax, secure: request.ssl?
    }
  end

  def prevent_sign_in_caching
    response.headers["Cache-Control"] = "no-store, private"
  end

  def restart_sign_in(error)
    raise error unless action_name == "create"

    # Reject the request without replaying credentials or clearing a valid login.
    prevent_sign_in_caching
    # CSRF verification runs before set_locale. Choose only visitor preferences
    # here: reading current_user could authenticate the rejected credentials.
    locale = [request.query_parameters["locale"], cookies.signed[:billie_locale],
      browser_locale, I18n.default_locale.to_s]
      .find { |value| value.is_a?(String) && I18n.available_locales.include?(value.to_sym) }
    flash[:alert] = I18n.t("billie.auth.page_expired", locale: locale)
    return render json: {destination: new_user_session_path} if interaction_request?

    redirect_to new_user_session_path, status: :see_other
  end
end
