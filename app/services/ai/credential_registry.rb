module Ai
  module CredentialRegistry
    TIERS = LayerConfig::SYSTEMS.keys.freeze
    MARKER = "baie_registry_v1" # Retained to identify historical encrypted rows.
    MODEL = /\A[[:alnum:]][[:alnum:]._:\/@+-]{0,119}\z/

    module_function

    PRODUCTION_SWITCH = "BILLIE_PRODUCTION_AI_LIVE"

    def live_enabled?
      # Real-data AI stays closed in Production during the academic Beta until the owner opens it with
      # BILLIE_PRODUCTION_AI_LIVE=1 on the Production deployment (ops/cloud-run/activate_prod.py --enable-production-ai).
      return ENV[PRODUCTION_SWITCH] == "1" if LayerConfig.environment == "production"
      return true unless Managed.development_infrastructure?
      ENV.fetch("BILLIE_DEV_AI_LIVE", Rails.env.production? ? "0" : "1") == "1"
    end

    def check_budget!(events, limits, proposed)
      usage = UsageEvent.allowance_usage(events)
      raise Error, :limit_reached if limits["monthly_requests"] && usage[:requests] >= limits["monthly_requests"]
      Limits.check_limit!(limits["monthly_tokens"], usage[:tokens], proposed&.fetch(:tokens))
      cap = limits["monthly_cost_micros"]
      raise Error, :blocked_by_policy if cap && proposed && proposed[:cost_micros].nil?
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
      raise Error, :rate_limited if events.since(now - 1.minute).count >= row.fetch("requests_per_minute")
      events = events.since(now.beginning_of_month)
      check_budget!(events, row.slice(*LayerConfig::LIMITS), proposed)
    end
  end
end
