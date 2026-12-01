# The Demo Data Studio ownership link, sent only to the signed-in account's own stored address.
class DemoStudioMailer < ApplicationMailer
  def verify(user, url)
    @url = url
    locale = params&.dig(:locale).to_s
    locale = I18n.default_locale.to_s unless I18n.available_locales.map(&:to_s).include?(locale)
    I18n.with_locale(locale) do
      headers["X-PM-Tag"] = "demo-studio-verification"
      mail(to: user.email, subject: I18n.t("billie.demo_studio.mail.subject"), template_path: "demo_studio_mailer", template_name: "verify")
    end
  end
end
