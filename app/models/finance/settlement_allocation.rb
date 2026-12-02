module Finance
  # Portion of a settlement that settles (a portion of) one transaction. Many-to-many.
  class SettlementAllocation < ActiveRecord::Base
    self.table_name = "finance_settlement_allocations"

    belongs_to :user
    belongs_to :settlement, class_name: "Finance::Settlement", inverse_of: :allocations
    belongs_to :finance_transaction, class_name: "Finance::Transaction", foreign_key: :transaction_id

    validates :settled_amount, presence: true
    validate { errors.add(:base, :same_owner) if settlement && settlement.user_id != user_id }
    validate { errors.add(:base, :same_owner) if finance_transaction && finance_transaction.user_id != user_id }
  end
end
