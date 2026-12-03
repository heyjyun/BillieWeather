module BillieCredits
  # Prices a set of activities. A quote neither reserves nor issues units.
  # Callers must obtain the verified set from a trusted review, never a submitter.
  module RewardPolicy
    POLICY = JSON.parse(Rails.root.join("config/billie_credits/rewards.v1.json").read, freeze: true)
    ACTIVITIES = POLICY.fetch("activities")
    raise ArgumentError, "invalid contribution price" unless ACTIVITIES.values.all? { |n| n.is_a?(Integer) && n >= 0 }

    module_function

    def quote(user:, activities:)
      Community::MembershipEntitlements.with_contribution_reward!(user) { calculate(activities) }
    end

    def calculate(activities)
      items = activities.uniq.to_h { |activity| [activity, ACTIVITIES.fetch(activity)] }
      {version: POLICY.fetch("version"), items: items, potential: items.values.sum}
    end
    private_class_method :calculate
  end
end
