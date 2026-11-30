module Ai
  # LEGACY, unused: one AI account or endpoint a person connected through the retired website AI
  # Connections (an API key, a local server, an OpenClaw gateway). No page, API or request path creates,
  # reads or routes to these rows any more (docs/architecture/ai-architecture-v2.md §3); the table and
  # this model stay for compatibility and the Python migration. Owned by exactly one user. The secret
  # is encrypted at rest and never rendered, logged or returned by any API.
  class Connection < ActiveRecord::Base
    self.table_name = "ai_connections"

    STATUSES = %w[unverified active error revoked].freeze
    MAX_SECRET = 4_000

    belongs_to :user
    encrypts :secret

    validates :provider, inclusion: {in: ->(_) { ProviderCatalog.connectable_keys }}
    validates :status, inclusion: {in: STATUSES}
    validates :label, length: {maximum: 60}
    validates :model, length: {maximum: 120}, format: {with: /\A[\w.:\/@+-]*\z/}, allow_blank: true
    validates :base_url, length: {maximum: 300}
    validates :secret, length: {maximum: MAX_SECRET}, if: :credential_storage_available?
    validate :provider_requirements

    scope :usable, -> { where(revoked_at: nil).where.not(status: %w[revoked]) }

    def definition = ProviderCatalog.fetch(provider)
    def local? = definition.local
    def revoked? = revoked_at.present? || status == "revoked"
    def display_name = label.presence || definition.name
    def endpoint = base_url.presence || definition.base_url
    def effective_model = model.presence || definition.default_model

    # The stored secret, or nil when it can no longer be decrypted (keys rotated): treated as revoked.
    def credential_storage_available? = Rails.application.config.x.ai_credentials_available == true

    def api_key
      secret if credential_storage_available?
    rescue ActiveRecord::Encryption::Errors::Decryption
      nil
    end

    def consented? = data_sharing_consented_at.present?

    # Usable for a request right now (ownership is checked by the caller's scope).
    def ready?
      status == "active" && !revoked? && definition.connectable? && (!definition.requires_secret || api_key.present?) && (local? || consented?)
    end

    def revoke!
      update_columns(secret: nil, status: "revoked", revoked_at: Time.current, updated_at: Time.current)
    end

    def adapter(model: nil)
      raise Error, :invalid_endpoint if base_url.present? && !definition.custom_endpoint
      definition.adapter_class.new(provider: provider, base_url: endpoint, api_key: api_key, model: model.presence || effective_model,
        allow_private: local? || definition.private_network, guard: base_url.present? || local? || definition.private_network)
    end

    # What any client may see. Never the secret, not even a prefix.
    def as_public_json
      {id: id, provider: provider, name: display_name, model: effective_model, base_url: (endpoint if definition.custom_endpoint),
       status: status, local: local?, has_secret: api_key.present?, consented: consented?, capabilities: capabilities,
       last_verified_at: last_verified_at&.iso8601, last_error: last_error}.compact
    end

    private

    def provider_requirements
      return unless ProviderCatalog.key?(provider)
      d = definition
      errors.add(:provider, I18n.t("billie.ai.settings.unavailable")) unless d.connectable?
      if !credential_storage_available? && (d.requires_secret || read_attribute_before_type_cast(:secret).present?)
        errors.add(:base, I18n.t("billie.ai.errors.not_configured"))
        return
      end
      errors.add(:secret, :blank) if d.requires_secret && !revoked? && api_key.blank?
      errors.add(:base_url, :blank) if d.custom_endpoint && endpoint.blank?
      # Built-in endpoints are trusted constants; a person-supplied one is checked here and again,
      # with the resolved address pinned, before every request (Adapters::Base).
      if base_url.present?
        raise Ai::Error, :invalid_endpoint unless d.custom_endpoint
        EndpointGuard.validate!(base_url, allow_private: d.local || d.private_network)
      end
    rescue Ai::Error => error
      errors.add(:base_url, error.message)
    end
  end
end
