# /rails/mailers/welcome_mailer/welcome in Development. Add ?locale=ja (or es, ko, zh-CN, zh-TW) for other languages.
class WelcomeMailerPreview < ActionMailer::Preview
  def welcome
    WelcomeMailer.with(locale: params[:locale] || "en").welcome(User.first)
  end
end
