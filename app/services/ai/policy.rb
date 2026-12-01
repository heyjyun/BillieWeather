module Ai
  # Permission checks for one target, before any data leaves BillieWeather. Only BillieWeather AI's
  # managed providers are ever allowed (docs/architecture/ai-architecture-v2.md §4); a person's own
  # connections are refused even if a forged target names one.
  module Policy
    module_function

    def check!(user, preference, target, proposed: nil, now: Time.current)
      # Explore Demo visitors never spend BillieWeather AI; their AI Insight is the deterministic S0 analysis.
      raise Error, :blocked_by_policy if user.respond_to?(:demo?) && user.demo?
      raise Error, :blocked_by_policy unless target.is_a?(Router::Target) && target.managed?
      # Includes the retired local-only and no-cloud switches: they still mean "no BillieWeather AI"
      # until the person allows it again in Privacy & Permissions, which clears them.
      raise Error, :blocked_by_policy unless preference.managed_ai_allowed?
      raise Error, :not_configured unless CredentialRegistry.live_enabled? && target.same_connection?(LayerConfig.target(target.tier))
      Limits.check!(user, preference, proposed: proposed, now: now)
      CredentialRegistry.check_managed_limits!(user, target, proposed: proposed, now: now)
      Entitlements.check!(user, target, proposed: proposed, now: now)
      true
    end
  end
end
