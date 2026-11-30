module Ai
  # References bind one credential to one provider and environment. Development
  # overrides also bind to a developer account. Only adapters retrieve secret material.
  module CredentialRegistry
    TIERS = %w[S1 S2 S3].freeze
    PROVIDERS = %w[openai anthropic gemini deepseek openrouter openai_compatible ollama lmstudio llamacpp].freeze
    MARKER = "baie_registry_v1"
    MODEL = /\A[[:alnum:]][[:alnum:]._:\/@+-]{0,119}\z/
    module_function

    def local_registry?(user) = Rails.env.local? && user.developer?
    def live_enabled? = !Managed.development_infrastructure? || ENV["BILLIE_DEV_AI_LIVE"] == "1"

    def records(user)
      raise Error, :blocked_by_policy unless local_registry?(user)
      Connection.where(user_id: user.id).usable.where("capabilities @> ?", {MARKER => true}.to_json)
    end

    def metadata(record)
      {id: record.id, provider: record.provider, verified_at: record.last_verified_at&.iso8601(6), has_secret: record.secret_before_type_cast.present?,
       monthly_requests: record.capabilities["monthly_requests"], updated_at: record.updated_at.iso8601(6)}
    end

    def save(user, id:, provider:, secret:, endpoint:, monthly_requests:)
      raise Error, :unsupported unless PROVIDERS.include?(provider)
      raise Error, :invalid_result unless monthly_requests.is_a?(Integer) && monthly_requests.between?(0, 1_000_000)
      user.with_lock do
        scope = records(user)
        record = id ? scope.find(id) : scope.new
        raise Error, :blocked_by_policy if record.persisted? && record.provider != provider
        raise Error, :limit_reached if record.new_record? && scope.limit(33).count >= 32
        definition = ProviderCatalog.fetch(provider)
        raise Error, :invalid_result if !definition.requires_secret && secret.present?
        if definition.requires_secret && Rails.env.development? && !Rails.application.config.x.baie_durable_encryption
          raise Error, :not_configured
        end
        raise Error, :invalid_result if secret.present? && (!secret.is_a?(String) || secret.bytesize > Connection::MAX_SECRET || secret.match?(/[[:cntrl:]]/))
        if endpoint.present?
          raise Error, :invalid_endpoint unless endpoint.is_a?(String) && endpoint.bytesize <= 300 && !Finance::ProviderPrivacy.sensitive?(endpoint)
          key = secret.presence || record.api_key
          raise Error, :invalid_endpoint if key.present? && endpoint.include?(key)
        end
        record.assign_attributes(provider: provider, status: "unverified", last_verified_at: nil,
          capabilities: {MARKER => true, "monthly_requests" => monthly_requests}, base_url: endpoint.presence || record.base_url)
        record.secret = secret if secret.present?
        record.save!
        disable_references(user, record.id)
        preference = Preference.for(user)
        caps = preference.baie_layers.fetch("provider_caps", {}).merge(provider => monthly_requests)
        preference.update!(baie_layers: preference.baie_layers.merge("provider_caps" => caps))
        metadata(record)
      end
    end

    def disable_references(user, id)
      preference = Preference.for(user)
      layers = preference.baie_layers.deep_dup
      layers.each_value { |entry| entry["enabled"] = false if entry["ref"] == id }
      preference.update!(baie_layers: layers) if layers != preference.baie_layers
    end

    def remove(user, id)
      user.with_lock do
        records(user).find(id).revoke!
        disable_references(user, id)
      end
    end

    def assign(user, tier, ref:, model:, enabled:, monthly_requests:, monthly_tokens:, monthly_cost_micros:)
      limits = [monthly_requests, monthly_tokens, monthly_cost_micros]
      raise Error, :invalid_result unless TIERS.include?(tier) && model.is_a?(String) && MODEL.match?(model) && !Finance::ProviderPrivacy.sensitive?(model) &&
        limits.all? { |n| n.is_a?(Integer) && n.between?(0, 2_147_483_647) } && [true, false].include?(enabled)
      user.with_lock do
        record = records(user).find(ref)
        preference = Preference.for(user)
        entry = {"ref" => record.id, "model" => model, "enabled" => enabled, "monthly_requests" => monthly_requests,
          "monthly_tokens" => monthly_tokens, "monthly_cost_micros" => monthly_cost_micros}
        preference.update!(baie_layers: preference.baie_layers.merge(tier => entry))
      end
    end

    def override(user, task)
      return unless local_registry?(user)
      tier = Router.tier(task)
      entry = Preference.for(user).baie_layers[tier]
      return unless entry && entry["enabled"] == true
      record = records(user).find_by(id: entry["ref"])
      return [] unless record && (record.local? || live_enabled?) && (!record.definition.requires_secret || record.api_key.present?)
      [DevelopmentTarget.new(connection: record, model: entry.fetch("model"), tier: tier, limits: entry)]
    end

    DevelopmentTarget = Data.define(:connection, :model, :tier, :limits) do
      def processor = connection.provider
      alias_method :provider, :processor
      def definition = connection.definition
      def managed? = false
      def local? = connection.local?
      def route = local? ? "local" : "own"
      def kind = :development
      def name
        host = URI(connection.endpoint).host
        "Development #{definition.name} (#{host}, credential #{connection.id})"
      end
      def same_connection?(other)
        other.is_a?(self.class) && other.connection.id == connection.id && other.connection.updated_at == connection.updated_at &&
          other.model == model && other.tier == tier && other.limits == limits
      end
      def adapter
        if processor == "gemini" && model == "gemini-decision-1"
          Adapters::GeminiDecision.new(provider: processor, model: model, base_url: "https://generativelanguage.googleapis.com/v1beta",
            api_key: connection.api_key, retries: 0)
        else
          connection.adapter(model: model)
        end
      end
    end

    def check_override!(user, preference, target, proposed:, now:)
      raise Error, :blocked_by_policy unless local_registry?(user) && target.connection.user_id == user.id &&
        (target.local? || (live_enabled? && preference.managed_ai_allowed?))
      events = user.ai_usage_events.since(now.beginning_of_month).chargeable
      by_credential = events.where(connection_id: target.connection.id)
      provider_limit = target.connection.capabilities.fetch("monthly_requests")
      raise Error, :rate_limited if by_credential.count >= provider_limit
      all_refs_limit = preference.baie_layers.fetch("provider_caps", {})[target.processor]
      if all_refs_limit && events.where(provider: target.processor, route: %w[own local]).count >= all_refs_limit
        raise Error, :rate_limited
      end
      proposed ||= {tokens: 0, cost_micros: 0} if target.local?
      tasks = Router::TIERS.select { |_, tier| tier == target.tier }.keys
      check_budget!(events.where(task: tasks), target.limits, proposed)
      Limits.check!(user, preference, proposed: proposed, now: now)
    end

    def check_budget!(events, limits, proposed)
      usage = UsageEvent.allowance_usage(events)
      raise Error, :limit_reached if limits["monthly_requests"] && usage[:requests] >= limits["monthly_requests"]
      Limits.check_limit!(limits["monthly_tokens"], usage[:tokens], proposed&.fetch(:tokens))
      cap = limits["monthly_cost_micros"]
      raise Error, :blocked_by_policy if cap && proposed && proposed[:cost_micros].nil?
      Limits.check_limit!(cap, usage[:cost_micros], proposed&.fetch(:cost_micros))
    end

    def check_managed_limits!(user, target, proposed:, now:)
      return unless TIERS.include?(target.tier)
      limits = {}
      %w[monthly_requests monthly_tokens monthly_cost_micros].each do |key|
        value = ENV["BILLIE_AI_#{target.tier}_#{key.upcase}"]
        next if value.nil?
        limit = Integer(value, exception: false)
        raise Error, :blocked_by_policy unless limit && limit >= 0
        limits[key] = limit
      end
      return if limits.empty?
      tasks = Router::TIERS.select { |_, tier| tier == target.tier }.keys
      check_budget!(user.ai_usage_events.since(now.beginning_of_month).chargeable.where(task: tasks), limits, proposed)
    end

    # Operator-selected reference names never become URLs, filesystem paths or variable names
    # from client input. Production secrets may be injected by a pinned Secret Manager binding.
    def managed_key(provider, tier)
      ref = ENV["BILLIE_AI_#{provider.upcase}_#{tier}_CREDENTIAL_REF"]
      return Managed.api_key_for(provider) if ref.blank?
      return unless /\A[a-z][a-z0-9_]{0,39}\z/.match?(ref)
      env = Managed.development_infrastructure? ? "development" : Rails.env.to_s
      Managed.server_credentials.dig(:baie, env.to_sym, provider.to_sym, ref.to_sym).presence ||
        ENV["BILLIE_#{env.upcase}_AI_#{provider.upcase}_#{ref.upcase}_SECRET"].presence
    end
  end
end
