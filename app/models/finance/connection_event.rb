module Finance
  # Connect's audit log (§8.4): one immutable row per consent, connect, disconnect, reauthorize, sync or
  # error on a Finance::InstitutionConnection. Only ever written by
  # Finance::InstitutionConnection#record_event! (and the lifecycle methods built on it), in the same
  # transaction as the state change it describes -- never appended to ad hoc by a controller or service,
  # so the log and the connection's current state can never drift apart.
  class ConnectionEvent < ActiveRecord::Base
    self.table_name = "finance_connection_events"

    EVENT_TYPES = %w[initiate consent connect disconnect reauthorize sync_transactions sync_balances revoke error callback].freeze
    ACTORS = %w[user system provider mock].freeze

    belongs_to :institution_connection, class_name: "Finance::InstitutionConnection", inverse_of: :connection_events
    belongs_to :user

    validates :event_type, inclusion: {in: EVENT_TYPES}
    validates :actor, inclusion: {in: ACTORS}
    validates :occurred_at, presence: true
    validate :same_owner_as_connection

    scope :newest_first, -> { order(occurred_at: :desc, id: :desc) }

    def as_json_summary
      {id: id, event_type: event_type, actor: actor, occurred_at: occurred_at.iso8601, metadata: metadata}
    end

    private

    def same_owner_as_connection
      errors.add(:institution_connection, :same_owner) if institution_connection && user_id != institution_connection.user_id
    end
  end
end
