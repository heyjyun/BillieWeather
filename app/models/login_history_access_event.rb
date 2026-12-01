# Audit trail of the Login History page itself: every view and every CSV export, with the filters used.
class LoginHistoryAccessEvent < ApplicationRecord
  ACTIONS = %w[view export].freeze

  belongs_to :actor, class_name: "User", optional: true

  validates :action, inclusion: {in: ACTIONS}
  validates :actor_email, presence: true
end
