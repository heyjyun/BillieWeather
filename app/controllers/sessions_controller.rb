class SessionsController < Devise::SessionsController
  include Sessions::ControllerBase

  layout "billie"
  # Declared before the other prepended callbacks so that it runs after them (rate limit, CSRF check) and before
  # Bullet Train's callbacks, which can authenticate the posted password.
  prepend_before_action :refuse_unusable_password, only: :create
  # Password guessing from one address: 10 a minute is far above any person, and Devise lockable still limits
  # attempts per account. prepend: Bullet Train's callbacks read current_user, which can authenticate the posted
  # password, so the limit must run before them or a throttled request would still sign in.
  rate_limit to: 10, within: 1.minute, by: -> { request.remote_ip }, only: :create, prepend: true,
    with: -> { sign_in_rate_limited }
  # Bullet Train reads current_user in its callbacks. On a login POST that can
  # authenticate the password and rotate the CSRF token, so verify the form first.
  prepend_before_action :verify_authenticity_token, only: :create
  after_action :prevent_sign_in_caching, only: [:new, :create, :status]

  after_action :remember_google_sign_out, only: :destroy
  after_action :explain_remaining_accounts, only: :destroy
  rescue_from ActionController::InvalidAuthenticityToken, with: :restart_sign_in

  # A lost POST response may still have installed a valid session cookie.
  def status
    render json: {destination: (after_sign_in_path_for(current_user) if user_signed_in?)}
  end

  # Multi-Account 1.0: re-authenticating a listed account fills in its address (set by MultiAccountsController,
  # never taken from the URL).
  def new
    super do |user|
      hint = session[:billie_login_hint]
      user.email = hint if user.email.blank? && hint.is_a?(String)
    end
  end

  def create
    super do |user|
      finish_sign_in(user)
      return render json: {destination: after_sign_in_path_for(user)} if interaction_request?
    end
  end

  private

  # bcrypt raises on a NUL byte, so such a password would end in a 500. It can never be right: answer exactly as
  # for any wrong password (Warden's failure app re-renders the form; Login History records the failure as usual).
  def refuse_unusable_password
    password = params.dig(:user, :password)
    return unless password.is_a?(String) && password.include?("\0")
    # Runs before set_locale: choose from visitor preferences only, as restart_sign_in does.
    throw :warden, auth_options.merge(message: :invalid, locale: visitor_locale)
  end

  # A failed sign-in re-renders the form through #new (Devise's recall), which builds a User from the posted
  # parameters. The form never shows the password again, and assigning it would hash it a second time (and raise
  # on a password bcrypt cannot hash), so #new leaves it out.
  def sign_in_params
    (action_name == "new") ? super.except(:password) : super
  end

  def sign_in_rate_limited
    prevent_sign_in_caching
    flash[:alert] = I18n.t("billie.auth.rate_limited", locale: visitor_locale)
    return render json: {destination: new_user_session_path} if interaction_request?

    redirect_to new_user_session_path, status: :see_other
  end

  def finish_sign_in(user)
    identity = session.delete(:pending_google_identity)
    if identity && GoogleSignIn.connect_after_password_sign_in!(user: user, identity: identity)
      flash[:notice] = t("billie.auth.google_connected")
    end
    flash[:login_toast] = flash[:notice] if flash[:notice].present?
    flash.delete(:notice)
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

  # "Switch account" (demo accounts) signs out and returns to the sign-in page. With other accounts still signed in
  # on this browser (Multi-Account 1.0), the sign-in page shows them to choose from; nobody is switched to silently.
  def after_sign_out_path_for(resource_or_scope)
    (params[:switch_account].present? || DeviceAccounts.for(request).any?) ? new_user_session_path : super
  end

  # Multi-Account 1.0: signing out of one account leaves the others on this browser signed in; say so.
  def explain_remaining_accounts
    flash[:notice] = t("billie.multi_account.signed_out_current") if DeviceAccounts.for(request).any?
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
    locale = visitor_locale
    flash[:alert] = I18n.t("billie.auth.page_expired", locale: locale)
    return render json: {destination: new_user_session_path} if interaction_request?

    redirect_to new_user_session_path, status: :see_other
  end
end
