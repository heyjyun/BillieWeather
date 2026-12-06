class Invitation < ApplicationRecord
  include Invitations::Base

  # 🚅 add concerns above.

  # 🚅 add belongs_to associations above.

  # 🚅 add has_many associations above.

  # 🚅 add oauth providers above.

  # 🚅 add has_one associations above.

  # 🚅 add scopes above.

  # 🚅 add validations above.

  # 🚅 add callbacks above.

  # 🚅 add delegations above.

  # Mail may be suspended or Postmark may refuse: creating an invitation must never fail because of it, and no
  # delivery is attempted while mail is unavailable (the controller tells the inviter). The link still works.
  def send_invitation_email
    return unless MailDeliveryState.available?
    super
  rescue => error
    Rails.logger.warn("[invitation] invitation email not delivered: #{error.class.name}")
    nil
  end

  # 🚅 add methods above.
end
