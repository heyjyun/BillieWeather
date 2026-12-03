module Community
  # Policy checks use the current grant row even if a caller preloaded old badges.
  # Mutating reward stages must do their work inside with_contribution_reward!.
  module MembershipEntitlements
    class Ineligible < StandardError; end
    module_function

    def contribution_grant(user)
      Honor.active.where(user_id: user.id, kind: "founding_member").where(granted_at: ..Time.current)
    end

    def contribution_rewards?(user)
      eligible_account?(user) && contribution_grant(user).exists?
    end

    def eligible_account?(user)
      BillieCredits::RewardPolicy::POLICY.fetch("contribution_rewards_enabled") == true && user&.persisted? && !user.demo?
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
