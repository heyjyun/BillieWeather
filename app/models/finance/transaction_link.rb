module Finance
  # An explicit relation between entries (transfer legs, card payment, refund of an expense, duplicate).
  # Automation only suggests; a person confirms.
  class TransactionLink < ActiveRecord::Base
    self.table_name = "finance_transaction_links"
    include JournalSource

    belongs_to :user
    belongs_to :from_transaction, class_name: "Finance::Transaction"
    belongs_to :to_transaction, class_name: "Finance::Transaction", optional: true

    validates :link_type, inclusion: {in: Domain::LINK_TYPES}
    validates :status, inclusion: {in: Domain::LINK_STATUSES}
    validates :decided_by, inclusion: {in: Domain::DECIDED_BY}
    validate :same_owner
    validate :transfer_balances

    scope :confirmed, -> { where(status: "confirmed") }
    scope :suggested, -> { where(status: "suggested") }

    private

    def same_owner
      [from_transaction, to_transaction].compact.each do |entry|
        errors.add(:base, :same_owner) if entry.user_id != user_id
      end
    end

    # Reconcile each confirmed leg against its original amount and denomination.
    def transfer_balances
      return unless %w[transfer card_payment].include?(link_type) && status == "confirmed" && to_transaction
      if fx_details
        source = from_transaction
        destination = to_transaction
        fee = BigDecimal(fx_details.fetch("fee").to_s)
        valid = source.bank_account_id != destination.bank_account_id && source.amount.negative? && destination.amount.positive? &&
          fx_details["source_currency"] == source.bank_account.currency && fx_details["destination_currency"] == destination.bank_account.currency &&
          source.amount.abs == BigDecimal(fx_details.fetch("source_amount")) && destination.amount == BigDecimal(fx_details.fetch("destination_amount")) &&
          fee >= 0 && fee < source.amount.abs && (source.bank_account.currency != destination.bank_account.currency || destination.amount + fee == source.amount.abs)
        errors.add(:base, :unbalanced) unless valid
        return
      end
      errors.add(:base, :unbalanced) if from_transaction.bank_account&.currency != to_transaction.bank_account&.currency
      errors.add(:base, :unbalanced) unless (from_transaction.amount + to_transaction.amount).zero?
    end
  end
end
