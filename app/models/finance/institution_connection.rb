module Finance
  # Connect (Financial Data Hub §8): one link between a person and a financial institution through a
  # named provider adapter (Finance::Connect::ProviderAdapter). No real provider is configured today
  # (§8.3), so every connection in Development and Production either stays "pending" or is answered
  # "not_available" by Finance::ConnectionsController before a row like this is ever created with a
  # non-empty provider_key other than the mock one -- and the mock provider only exists for this app's
  # own test suite (Finance::Connect::ProviderRegistry). access_token/refresh_token are encrypted the
  # same way app/models/ai/connection.rb encrypts :secret, never stored in the clear, and only ever
  # written when ActiveRecord::Encryption has real keys (config/initializers/ai_credentials.rb) --
  # otherwise they stay nil, exactly like Ai::Connection#credential_storage_available?.
  #
  # Every lifecycle method below writes a Finance::ConnectionEvent in the same transaction as the state
  # change (§8.4 audit logging): nothing updates `status` directly from outside this class.
  class InstitutionConnection < ActiveRecord::Base
    self.table_name = "finance_institution_connections"

    STATUSES = %w[pending connected error revoked].freeze
    HEALTH_STATUSES = %w[unknown healthy degraded error revoked].freeze
    ACTIVE_STATUSES = %w[pending connected].freeze

    belongs_to :user
    has_many :connected_accounts, class_name: "Finance::ConnectedAccount", foreign_key: :institution_connection_id, dependent: :destroy, inverse_of: :institution_connection
    has_many :connection_events, -> { order(occurred_at: :desc, id: :desc) }, class_name: "Finance::ConnectionEvent", foreign_key: :institution_connection_id, dependent: :destroy, inverse_of: :institution_connection

    encrypts :access_token
    encrypts :refresh_token

    validates :institution_ref, presence: true, length: {maximum: 160}
    validates :provider_key, presence: true, length: {maximum: 40}
    validates :status, inclusion: {in: STATUSES}
    validates :health_status, inclusion: {in: HEALTH_STATUSES}
    validates :institution_country, format: {with: /\A[A-Z]{2}\z/}, allow_nil: true
    validate :no_duplicate_active_connection

    scope :active, -> { where(status: ACTIVE_STATUSES) }

    def connected? = status == "connected"

    def revoked? = status == "revoked"

    # What a frontend needs for the workspace list (§8.1): status, last sync, health, consent, and the
    # accounts discovered so far. Never includes access_token/refresh_token.
    def as_json_summary
      {
        id: id, provider_key: provider_key, status: status, health_status: health_status,
        institution: {ref: institution_ref, name: institution_name, country: institution_country, category: institution_category},
        external_item_id: external_item_id, consent_scope: consent_scope, consent_recorded_at: consent_recorded_at&.iso8601,
        last_synced_at: last_synced_at&.iso8601, last_error: last_error, created_at: created_at.iso8601,
        accounts: connected_accounts.map(&:as_json_summary)
      }
    end

    # §8.4 "require explicit account-owner consent (record it)". `scope` is whatever the adapter's
    # initiate_consent/handle_callback reported the person was asked to approve (read-only account
    # access, which account types, etc) -- stored as given, never inferred.
    def record_consent!(scope:, actor: "user")
      update!(consent_scope: scope || {}, consent_recorded_at: Time.current)
      record_event!(event_type: "consent", actor: actor, metadata: {scope: scope})
    end

    # The provider confirmed the connection (handle_callback returned status "connected"). Tokens are
    # written only when encryption is actually configured (never in the clear).
    def connect!(external_item_id:, access_token: nil, refresh_token: nil, actor: "provider")
      transaction do
        attrs = {status: "connected", health_status: "healthy", external_item_id: external_item_id, last_error: nil}
        if credential_storage_available?
          attrs[:access_token] = access_token
          attrs[:refresh_token] = refresh_token
        end
        update!(attrs)
        record_event!(event_type: "connect", actor: actor, metadata: {external_item_id: external_item_id})
      end
    end

    # §8.4 revocation: the person disconnected the institution, or consent was revoked on the provider's
    # side. Tokens are cleared immediately -- a revoked connection never retains a usable credential.
    def revoke!(actor: "user", reason: nil)
      transaction do
        update!(status: "revoked", health_status: "revoked", access_token: nil, refresh_token: nil)
        record_event!(event_type: "revoke", actor: actor, metadata: {reason: reason}.compact)
      end
    end

    # §8.2 reauthorize: an existing connection's grant needs renewing (expired/invalidated token). Moves
    # back to "pending" so the same record is reused rather than creating a duplicate, satisfying the
    # one-active-connection-per-institution constraint through the whole flow.
    def reauthorize!(actor: "user")
      transaction do
        update!(status: "pending", health_status: "unknown", last_error: nil)
        record_event!(event_type: "reauthorize", actor: actor)
      end
    end

    def mark_error!(error:, actor: "provider")
      transaction do
        update!(status: "error", health_status: "error", last_error: error.to_s.truncate(500))
        record_event!(event_type: "error", actor: actor, metadata: {error: error.to_s.truncate(500)})
      end
    end

    def mark_synced!(kind:, at: Time.current)
      transaction do
        update!(last_synced_at: at)
        record_event!(event_type: "sync_#{kind}", actor: "system")
      end
    end

    # Upserts the adapter's discover_accounts output (Array<Hash> with :external_account_id, etc) by
    # external_account_id, so a repeated sync never creates duplicate rows (idempotent by construction).
    def replace_connected_accounts!(accounts_attrs)
      Array(accounts_attrs).each do |attrs|
        attrs = attrs.symbolize_keys
        account = connected_accounts.find_or_initialize_by(external_account_id: attrs.fetch(:external_account_id))
        account.assign_attributes(attrs.slice(:account_type, :currency, :display_name, :mask).merge(user_id: user_id))
        account.save!
      end
    end

    def record_event!(event_type:, actor:, metadata: {})
      connection_events.create!(user_id: user_id, event_type: event_type, actor: actor, occurred_at: Time.current, metadata: metadata || {})
    end

    private

    def credential_storage_available? = Rails.application.config.x.ai_credentials_available == true

    def no_duplicate_active_connection
      return unless institution_ref.present? && user_id.present? && ACTIVE_STATUSES.include?(status)
      scope = self.class.where(user_id: user_id, institution_ref: institution_ref, status: ACTIVE_STATUSES)
      scope = scope.where.not(id: id) if persisted?
      errors.add(:institution_ref, :taken) if scope.exists?
    end
  end
end
