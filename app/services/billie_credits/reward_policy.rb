module BillieCredits
  # Prices a set of activities with the reward policy in force (PolicyStore "rewards"). A quote neither
  # reserves nor issues units. Callers must obtain the verified set from a trusted review, never a
  # submitter. POLICY / ACTIVITIES are the PROVISIONAL seed (rewards.v1.json); developers change amounts
  # in the admin controls, which create a new policy version (owner decision D04).
  module RewardPolicy
    POLICY = PolicyStore.seed("rewards")
    ACTIVITIES = POLICY.fetch("activities")
    raise ArgumentError, "invalid contribution price" unless ACTIVITIES.values.all? { |n| n.is_a?(Integer) && n >= 0 }

    module_function

    def current = PolicyStore.settings("rewards")

    def version = current.fetch("version")

    def activities = current.fetch("activities")

    def activity?(name) = activities.key?(name.to_s)

    def quote(user:, activities:)
      Community::MembershipEntitlements.with_contribution_reward!(user) { calculate(activities) }
    end

    # Server-side price of a set of activities (each counted once). Unknown activities raise KeyError.
    def calculate(list, quality_adjustment_percent: 0)
      prices = activities
      items = list.uniq.to_h { |activity| [activity, prices.fetch(activity)] }
      base = items.values.sum
      {version: version, items: items, potential: (base * (100 + quality_adjustment_percent.to_i)) / 100}
    end
  end
end
