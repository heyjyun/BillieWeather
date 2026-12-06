module Feedback
  # Answer & Earn (Founding Member amendment). Every rule here is server-side; nothing a client sends about
  # membership, activities, amounts or eligibility is read. Membership is checked at three points:
  #   submission  quote(...)     a potential quote is computed and stored only for an active founding grant;
  #   validation and issuance  BillieCredits::RewardClaims re-checks under the grant row lock (Feedback::RewardClaims).
  # Mandatory clarification and rating-only feedback never earn credits. Amounts are never hardcoded here: they come
  # from the credits lane's policy (BillieCredits::RewardPolicy; owner decision D04: configured by its admin policy).
  module Rewards
    # Activities a submission can show as *potential*. Review-only bonuses (reproducible_bug,
    # systemic_instruction_defect, evaluation_contribution) are never quoted or claimed from a submission.
    SUBMISSION_ACTIVITIES = %w[basic_feedback detailed_description expected_behavior authorized_diagnostics supporting_material].freeze

    module_function

    def eligible?(user) = Community::MembershipEntitlements.contribution_rewards?(user)

    # Current per-activity amounts and version of the credits policy in force (admin-editable, PROVISIONAL).
    def amounts = BillieCredits::RewardPolicy.activities.to_h
    def policy_version = BillieCredits::RewardPolicy.version

    # Per-activity potential for what this submission contains, or nil when the person is not eligible.
    def quote(user, report, mandatory_clarification:)
      return nil if mandatory_clarification || report.kind == "rating"
      activities = potential_activities(report)
      Community::MembershipEntitlements.with_contribution_reward!(user) do |grant|
        BillieCredits::RewardPolicy.quote(user: user, activities: activities).merge(grant_id: grant.id)
      end
    rescue Community::MembershipEntitlements::Ineligible
      nil
    end

    def potential_activities(report)
      list = ["basic_feedback"]  # only activities the policy in force prices (filtered below)
      list << "detailed_description" if report.description.present?
      list << "expected_behavior" if report.expected_behavior.present? || report.corrections.present?
      list << "authorized_diagnostics" if report.diagnostics_consent && report.diagnostics.present?
      list << "supporting_material" if report.attachments.attached?
      list & amounts.keys
    end

    # The verified set comes from the reviewer: basic feedback plus the quoted activities they found useful.
    def verified_activities(report, useful:)
      quoted = Array(report.reward_quote&.dig("items")&.keys)
      (["basic_feedback"] + (Array(useful) & quoted)).uniq & amounts.keys
    end
  end
end
