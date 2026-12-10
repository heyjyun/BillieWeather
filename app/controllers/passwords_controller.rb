class PasswordsController < Devise::PasswordsController
  layout "billie"

  # Reset mail can be abused to flood an inbox or to spend the mail budget: per address, and per network.
  rate_limit to: 10, within: 15.minutes, by: -> { request.remote_ip }, only: :create, name: "ip", prepend: true,
    with: -> { password_reset_rate_limited }
  rate_limit to: 5, within: 15.minutes, only: :create, name: "email", prepend: true,
    by: -> { params.dig(:user, :email).to_s.strip.downcase.presence || request.remote_ip },
    with: -> { password_reset_rate_limited }

  before_action :ensure_recovery_delivery_configured, only: [:new, :create]
  rescue_from BilliePostmarkDelivery::Error, with: :recovery_temporarily_unavailable

  private

  def password_reset_rate_limited
    redirect_to new_user_password_path, alert: I18n.t("billie.auth.rate_limited", locale: visitor_locale), status: :see_other
  end

  def ensure_recovery_delivery_configured
    return if MailDeliveryState.available?

    recovery_temporarily_unavailable
  end

  def recovery_temporarily_unavailable
    redirect_to new_user_session_path,
      alert: t("billie.auth.recovery_unavailable"),
      status: :see_other
  end
end
