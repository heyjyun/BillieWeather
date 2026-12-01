# Informational security notices (docs/design/TRANSACTIONAL_EMAIL.md), sent by AccountSecurityNotice. Each names
# what changed and when, and carries the security-notice block. Never includes codes, secrets, IPs or financial data.
class AccountSecurityMailer < ApplicationMailer
  self.delivery_job = AccountSecurityDeliveryJob

  AccountSecurityNotice::KINDS.each do |kind|
    define_method(kind) { notice(kind) }
  end

  private

  def notice(kind)
    @user = params.fetch(:user)
    @kind = kind
    @scope = "billie.account_mail.#{kind}"
    nickname = @user.try(:preferred_name).to_s.squish.presence
    @greeting = I18n.t("billie.account_mail.greeting.#{nickname ? :named : :plain}", name: nickname)
    zone = ActiveSupport::TimeZone[@user.time_zone.to_s] || ActiveSupport::TimeZone[User::FINANCE_DEFAULT_TIME_ZONE]
    at = notice_time
    @when = I18n.l(at.in_time_zone(zone), format: :long) + " (#{zone.tzinfo.abbreviation(at)})"
    @details = new_sign_in_details if kind == :new_sign_in
    @reset_url = new_user_password_url
    name = @user.full_name.to_s.strip
    headers["X-PM-Tag"] = kind.to_s
    mail(to: name.present? ? email_address_with_name(@user.email, name) : @user.email,
      subject: I18n.t("#{@scope}.subject"), template_path: "account_security_mailer", template_name: "notice")
  end

  def notice_time
    Time.iso8601(params[:at].to_s)
  rescue ArgumentError
    Time.current
  end

  def new_sign_in_details
    unknown = I18n.t("billie.account_mail.new_sign_in.unknown")
    country = params[:country].presence
    country_name = country && (I18n.t("usage_regions.#{country}", default: "").presence || country)
    {
      I18n.t("billie.account_mail.new_sign_in.device") => I18n.t("billie.account_mail.new_sign_in.device_value",
        browser: params[:browser].presence || unknown, platform: params[:platform].presence || unknown),
      I18n.t("billie.account_mail.new_sign_in.location") => country_name || unknown
    }
  end
end
