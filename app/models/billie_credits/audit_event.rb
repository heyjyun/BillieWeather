module BillieCredits
  # Append-only record of membership changes and of every reward eligibility or review decision.
  class AuditEvent < ActiveRecord::Base
    self.table_name = "billie_credit_audit_events"

    DECISIONS = %w[allowed denied recorded].freeze

    belongs_to :user, optional: true

    validates :decision, inclusion: {in: DECISIONS}

    before_destroy { raise ActiveRecord::ReadOnlyRecord, "credit audit events are append-only" }

    def readonly? = persisted? || super

    def self.record!(action:, decision:, user: nil, actor: nil, reason: nil, honor: nil, subject: nil, policy_version: nil, details: {})
      create!(user_id: user&.id, actor_id: actor&.id, action: action, decision: decision, reason: reason&.to_s&.first(80),
        honor_id: honor.is_a?(Integer) ? honor : honor&.id, subject_type: subject&.class&.name&.demodulize, subject_id: subject&.id,
        policy_version: policy_version, details: details)
    end
  end
end
