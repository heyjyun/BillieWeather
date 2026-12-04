module BillieCredits
  # One per user. Holds no balance: the balance is the sum of its grants' projections, which only
  # BillieCredits::Accounting writes, under this row's lock, alongside immutable ledger lines.
  class Wallet < ActiveRecord::Base
    self.table_name = "billie_credit_wallets"

    belongs_to :user
    has_many :grants, class_name: "BillieCredits::Grant", inverse_of: :wallet
    has_many :entries, class_name: "BillieCredits::Entry", inverse_of: :wallet
    has_many :operations, class_name: "BillieCredits::Operation", inverse_of: :wallet
    has_many :reservations, class_name: "BillieCredits::Reservation", inverse_of: :wallet

    validates :status, inclusion: {in: %w[active frozen]}

    # The user's wallet, created on first write. Two first writers racing on the unique index both
    # end up with the same row.
    def self.for!(user)
      find_by(user_id: user.id) || create!(user: user)
    rescue ActiveRecord::RecordNotUnique
      find_by!(user_id: user.id)
    end
  end
end
