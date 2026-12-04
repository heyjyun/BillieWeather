module BillieCredits
  # One saved version of a developer-edited policy (rewards, ledger or pricing). Immutable: a change is a
  # new row with the next version number. Version 1 of every kind is the PROVISIONAL seed file.
  class PolicyVersion < ActiveRecord::Base
    self.table_name = "billie_credit_policy_versions"

    KINDS = %w[rewards ledger pricing].freeze

    validates :kind, inclusion: {in: KINDS}

    before_destroy { raise ActiveRecord::ReadOnlyRecord, "policy versions are immutable" }

    def readonly? = persisted? || super
  end
end
