module Ai
  module CredentialRegistry
    TIERS = LayerConfig::SYSTEMS.keys.freeze
    MARKER = "baie_registry_v1" # Retained to identify historical encrypted rows.
    MODEL = /\A[[:alnum:]][[:alnum:]._:\/@+-]{0,119}\z/

    module_function

    PRODUCTION_SWITCH = "BILLIE_PRODUCTION_AI_LIVE"

    def live_enabled?
      # Production AI is on wherever a managed layer is configured (owner instruction, 2026-12-01).
      # BILLIE_PRODUCTION_AI_LIVE=0 on the deployment is the operator's emergency off switch.
      return ENV[PRODUCTION_SWITCH] != "0" if LayerConfig.environment == "production"
      return true unless Managed.development_infrastructure?
      ENV.fetch("BILLIE_DEV_AI_LIVE", Rails.env.production? ? "0" : "1") == "1"
    end

    # Layer limits are optional administrative settings: nil or 0 means "no limit of this kind".
    def configured_limit(value) = (value.is_a?(Integer) && value.positive?) ? value : nil

    def check_budget!(events, limits, proposed)
      requests, tokens, cap = limits.values_at("monthly_requests", "monthly_tokens", "monthly_cost_micros").map { |v| configured_limit(v) }
      return unless requests || tokens || cap
      usage = UsageEvent.allowance_usage(events)
      raise Error, :limit_reached if requests && usage[:requests] >= requests
      Limits.check_limit!(tokens, usage[:tokens], proposed&.fetch(:tokens))
      raise Error, :blocked_by_policy if cap && proposed && proposed[:cost_micros].nil? && PricingRegistry.block_unpriced?
      Limits.check_limit!(cap, usage[:cost_micros], proposed&.fetch(:cost_micros))
    end

    # Admission and insertion share this transaction lock across tenants and worker processes.
    def lock_tier!(target)
      slot = TIERS.index(target.tier)
      raise Error, :blocked_by_policy unless slot
      UsageEvent.connection.execute("SELECT pg_advisory_xact_lock(176241218, #{slot})")
    end

    def check_managed_limits!(user, target, proposed:, now:)
      row = LayerConfig.metadata(target.tier)
      events = UsageEvent.chargeable.where(route: "managed", intelligence_layer: target.tier, credential_reference: LayerConfig.reference(target.tier),
        runtime_environment: LayerConfig.environment, simulated: Rails.env.test?)
      rpm = configured_limit(row["requests_per_minute"])
      raise Error, :rate_limited if rpm && events.since(now - 1.minute).count >= rpm
      events = events.since(now.beginning_of_month)
      check_budget!(events, row.slice(*LayerConfig::LIMITS), proposed)
    end
  end
end
