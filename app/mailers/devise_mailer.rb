# Overrides bullet_train's DeviseMailer, which always rewrote the recipient to the account's current email
# whenever the user has a display name. That sent Devise's "your email was changed" notice to the NEW address
# (the one an attacker would control) instead of the previous one. Keep the recipient Devise chose and only add
# the display name, quoted safely.
#
# Account mail (password reset, password changed, email changed, unlock) uses BillieWeather's own wording in
# the request's language (config/locales/billie_account_mail.*.yml), greets the person by nickname only, and
# never includes financial information.
class DeviseMailer < Devise::Mailer
  def headers_for(action, opts)
    headers = super
    address = opts[:to].presence || resource.email
    name = resource.full_name.to_s.strip
    headers[:to] = name.present? ? email_address_with_name(address, name) : address
    headers["X-PM-Tag"] = action.to_s
    headers[:subject] = I18n.t("billie.account_mail.#{action}.subject", default: headers[:subject])
    nickname = resource.try(:preferred_name).to_s.squish.presence
    @greeting = I18n.t("billie.account_mail.greeting.#{nickname ? :named : :plain}", name: nickname)
    @email = address
    headers
  end
end
