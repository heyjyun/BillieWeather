# /rails/mailers/account_security_mailer in Development (wrap in I18n.with_locale to see other languages).
class AccountSecurityMailerPreview < ActionMailer::Preview
  %i[google_linked].each do |kind|
    define_method(kind) { AccountSecurityMailer.with(user: User.first).public_send(kind) }
  end

  def new_sign_in
    AccountSecurityMailer.with(user: User.first, browser: "Safari", platform: "iOS", country: "US", at: Time.current.iso8601).new_sign_in
  end
end
