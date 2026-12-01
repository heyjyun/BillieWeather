class ApplicationMailer < ActionMailer::Base
  include Mailers::Base

  # Every BillieWeather email, Devise's included, uses the transactional layout (docs/design/TRANSACTIONAL_EMAIL.md)
  # instead of the Bullet Train theme layout, which linked a relative stylesheet and attached a logo image.
  layout "billie_mailer"
  # Postmark sends from MAIL_FROM (BilliePostmarkDelivery); this only labels mail kept by local delivery methods.
  default from: "BillieWeather <noreply@billieweather.com>"
  helper BillieEmailHelper
end
