module BillieCredits
  # One issued batch of units from one source. The *_units columns are the grant-level projection of
  # its ledger lines; a database check keeps them summing to `units`.
  class Grant < ActiveRecord::Base
    self.table_name = "billie_credit_grants"

    SOURCES = %w[subscription purchased contribution referral promotional compensation].freeze
    BUCKETS = %i[available_units reserved_units consumed_units revoked_units expired_units].freeze

    belongs_to :wallet, class_name: "BillieCredits::Wallet", inverse_of: :grants
    belongs_to :reward_claim, class_name: "BillieCredits::RewardClaim", optional: true
    has_many :entries, class_name: "BillieCredits::Entry", inverse_of: :grant

    validates :source, inclusion: {in: SOURCES}
    validates :units, numericality: {only_integer: true, greater_than: 0}

    scope :active, -> { where(status: "active") }
  end
end
