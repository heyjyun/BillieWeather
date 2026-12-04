module BillieCredits
  # Subscription entitlement contract (phase 35): one recurring allocation per wallet and period key
  # (e.g. "2026-12"), enforced by a unique index, with plan provenance. A future payment provider adapter
  # calls allocate! after it confirms a paid period. Disabled (ledger.v1.json subscription_allocations)
  # until the owner activates paid subscriptions (D02); no payment provider is connected.
  module Allocations
    PERIOD = /\A\d{4}-(0[1-9]|1[0-2])\z/

    module_function

    def enabled? = Policy.subscription_allocations_enabled?

    def allocate!(user:, plan_key:, period_key:, units:, actor: nil)
      raise Errors::Disabled, "subscription allocations are not active" unless enabled?
      raise Errors::Invalid, "invalid period" unless period_key.to_s.match?(PERIOD)
      raise Errors::Invalid, "invalid plan" unless plan_key.to_s.match?(/\A[a-z0-9_.\-]{1,40}\z/)
      Accounting.create_grant!(user: user, source: "subscription", units: units, idempotency_key: "allocation:#{plan_key}:#{period_key}", actor: actor,
        provenance_type: "subscription_plan", provenance_ref: plan_key.to_s, allocation_period_key: period_key.to_s)
    end
  end
end
