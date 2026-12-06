module BillieCredits
  # Accessors over the policies in force (BillieCredits::PolicyStore): ledger, pricing and rewards. Every
  # value is configurable by developers; none activates real-money purchase or charging (D02).
  module Policy
    module_function

    def ledger = PolicyStore.settings("ledger")

    def pricing = PolicyStore.settings("pricing")

    def rewards = PolicyStore.settings("rewards")

    def ledger_version = ledger.fetch("version")

    def pricing_version = pricing.fetch("version")

    def source_priority(source) = ledger.dig("sources", source.to_s, "priority") || 1_000

    def issuable_source?(source) = ledger.dig("sources", source.to_s, "issuable") == true

    def expiry_enabled? = ledger.dig("expiry", "enabled") == true

    # Days until a new grant of this source expires, or nil (never). Inert while expiry is disabled.
    # Contribution credits default to nil: earned rewards do not expire (D02).
    def expiry_days(source) = expiry_enabled? ? ledger.dig("expiry", "days_by_source", source.to_s) : nil

    def subscription_allocations_enabled? = ledger.dig("subscription_allocations", "enabled") == true

    def purchases_enabled? = false # real-money purchase is not approved (D02); PolicyStore refuses enabling it

    def free_feature?(feature) = ledger.fetch("free_features").include?(feature.to_s) || PolicyStore::PROTECTED_FREE_FEATURES.include?(feature.to_s)

    def reservation_ttl(seconds = nil)
      max = ledger.dig("reservations", "max_ttl_seconds")
      value = if seconds.nil?
        ledger.dig("reservations", "default_ttl_seconds")
      else
        (seconds.is_a?(Integer) ? seconds : Integer(seconds.to_s, 10, exception: false))
      end
      raise Errors::Invalid, "invalid reservation ttl" unless value.is_a?(Integer) && value.positive? && value <= max
      value.seconds
    end

    def limit(name) = rewards.dig("limits", name.to_s)

    def membership_change(name) = rewards.dig("membership_change", name.to_s)

    def allow_self_review? = rewards.dig("review", "allow_self_review") == true

    def settlement = rewards.fetch("settlement")

    def duplicate_handling = rewards.dig("duplicates", "handling")

    def quality_range = rewards.fetch("quality_adjustment").values_at("min_percent", "max_percent")
  end
end
