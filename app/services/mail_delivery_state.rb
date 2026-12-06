# Whether this deployment may send email. BILLIE_MAIL_DELIVERY=suspended is the reviewed Private Beta switch
# (ops/cloud-run activate_prod.py settings --mail-delivery): the Postmark integration, its credentials and the sender
# stay configured, but nothing tries to deliver. Every optional-mail path asks here, so suspended behaves like the
# existing "mail not configured" state (no forgot-password link, recovery refused, no welcome mail, no notices).
module MailDeliveryState
  module_function

  def suspended?
    ENV["BILLIE_MAIL_DELIVERY"].to_s == "suspended"
  end

  # Production also needs the complete Postmark configuration; other environments keep their local delivery methods.
  def available?
    return false if suspended?
    !Rails.env.production? || (ENV["POSTMARK_API_TOKEN"].present? && ENV["MAIL_FROM"].present?)
  end
end
