module Finance
  # Join row between an account and a reusable Finance::Tag (spec §10). Tags themselves are the same
  # ones used on transactions (finance_tags) — an account tag is not a second, duplicate tag concept.
  class AccountTag < ActiveRecord::Base
    self.table_name = "finance_account_tags"
    self.primary_key = [:account_id, :tag_id]

    belongs_to :bank_account, class_name: "Finance::BankAccount", foreign_key: :account_id, inverse_of: :account_tags
    belongs_to :tag, class_name: "Finance::Tag"

    before_validation { self.user_id ||= bank_account&.user_id }
  end
end
