module Community
  # Policy checks use the current grant row even if a caller preloaded old badges.
  # Mutating reward stages must do their work inside with_contribution_reward!.
  # Which badges qualify (default: founding_member only) and whether contribution rewards are on at all
  # come from the reward policy in force (BillieCredits::PolicyStore, developer-configurable, audited).
  module MembershipEntitlements
    class Ineligible < StandardError; end
    module_function

    def eligible_kinds
      kinds = BillieCredits::RewardPolicy.current.dig("eligibility", "honor_kinds")
      (kinds.is_a?(Array) && kinds.any?) ? kinds & Honor::KINDS : %w[founding_member]
    end

    def contribution_grant(user)
      Honor.active.where(user_id: user.id, kind: eligible_kinds).where(granted_at: ..Time.current).order(:id)
    end

    def contribution_rewards?(user)
      eligible_account?(user) && contribution_grant(user).exists?
    end

    def eligible_account?(user)
      BillieCredits::RewardPolicy.current.fetch("contribution_rewards_enabled") == true && user&.persisted? && !user.demo?
    end

    def with_contribution_reward!(user)
      raise Ineligible unless eligible_account?(user)
      Honor.transaction do
        grant = contribution_grant(user).lock.first
        raise Ineligible unless grant
        yield grant
      end
    end
  end
end
