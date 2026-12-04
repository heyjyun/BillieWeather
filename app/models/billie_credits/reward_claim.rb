module BillieCredits
  # A Founding Member's claim for a contribution reward: pending -> validated -> issued, or rejected /
  # reversed. Only BillieCredits::RewardClaims changes it; each decision records the membership grant
  # it saw (submitted_honor_id / validated_honor_id / issued_honor_id).
  class RewardClaim < ActiveRecord::Base
    self.table_name = "billie_credit_reward_claims"

    STATUSES = %w[pending validated issued rejected reversed].freeze
    CONTRIBUTION_TYPES = %w[report_issue answer_and_earn correct_and_earn contribute_and_earn].freeze
    OPEN = %w[pending validated].freeze

    belongs_to :user
    belongs_to :reviewer, class_name: "User", optional: true
    belongs_to :grant, class_name: "BillieCredits::Grant", optional: true

    validates :status, inclusion: {in: STATUSES}
    validates :contribution_type, inclusion: {in: CONTRIBUTION_TYPES}

    scope :open, -> { where(status: OPEN) }

    def open? = OPEN.include?(status)
  end
end
