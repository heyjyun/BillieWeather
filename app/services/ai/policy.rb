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
      # A Demo workspace follows its operator's AI decisions (DemoStudio::AiPermission); limits stay the data owner's.
      decider = DemoStudio::AiPermission.decider(user)
      permission = decider.equal?(user) ? preference : Preference.for(decider)
      raise Error, :blocked_by_policy unless permission.managed_ai_allowed? || ask_billie_consented?(decider, permission)
      raise Error, :not_configured unless CredentialRegistry.live_enabled? && target.same_connection?(LayerConfig.target(target.tier))
      Limits.check!(user, preference, proposed: proposed, now: now)
      CredentialRegistry.check_managed_limits!(user, target, proposed: proposed, now: now)
      Entitlements.check!(user, target, proposed: proposed, now: now)
      true
    end

    # Ask Billie asks for its own consent the first time it opens (Finance::AskBilliePermission). Either answer
    # (with or without financial data) allows its questions to reach BillieWeather AI, only for calls made by
    # Ask Billie (Ai::Current.purpose) and only while the person has not turned BillieWeather AI off.
    def ask_billie_consented?(user, preference)
      Current.purpose == :ask_billie && preference.managed_ai_switch_on? && Finance::AskBilliePermission.configured?(user)
    end
  end
end
