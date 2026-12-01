# Overrides bullet_train's DeviseMailer, which always rewrote the recipient to the account's current email
# whenever the user has a display name. That sent Devise's "your email was changed" notice to the NEW address
# (the one an attacker would control) instead of the previous one. Keep the recipient Devise chose and only add
# the display name, quoted safely.
class DeviseMailer < Devise::Mailer
  def headers_for(action, opts)
    headers = super
    address = opts[:to].presence || resource.email
    name = resource.full_name.to_s.strip
    headers[:to] = name.present? ? email_address_with_name(address, name) : address
    @email = address
    headers
  end
end
