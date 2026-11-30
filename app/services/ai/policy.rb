module Ai
  # Permission checks for one target, before any data leaves BillieWeather. Only BillieWeather AI's
  # managed providers are ever allowed (docs/architecture/ai-architecture-v2.md §4); a person's own
  # connections are refused even if a forged target names one.
  module Policy
    module_function

    def check!(user, preference, target, proposed: nil, now: Time.current)
      if target.is_a?(CredentialRegistry::DevelopmentTarget)
        return CredentialRegistry.check_override!(user, preference, target, proposed: proposed, now: now)
      end
      raise Error, :blocked_by_policy unless target.is_a?(Router::Target) && target.managed?
      # Includes the retired local-only and no-cloud switches: they still mean "no BillieWeather AI"
      # until the person allows it again in Privacy & Permissions, which clears them.
      raise Error, :blocked_by_policy unless preference.managed_ai_allowed?
      raise Error, :not_configured unless Managed.provider_configured?(target.processor, target.tier) && CredentialRegistry.live_enabled?
      if Managed.development_infrastructure?
        caps = {monthly_spend_limit_micros: "MONTHLY_COST_MICROS", monthly_token_limit: "MONTHLY_TOKENS"}
        caps.each do |personal, setting|
          configured = Integer(ENV["BILLIE_AI_#{target.tier}_#{setting}"], exception: false)
          raise Error, :blocked_by_policy unless preference.public_send(personal).to_i.positive? || configured&.positive?
        end
      end
      Limits.check!(user, preference, proposed: proposed, now: now)
      CredentialRegistry.check_managed_limits!(user, target, proposed: proposed, now: now)
      Entitlements.check!(user, target, proposed: proposed, now: now)
      true
    end
  end
end
