module BillieCredits
  # The idempotency record of one write: (wallet, idempotency_key) is unique. A replay with the same
  # request digest returns `result`; a different request under the same key is a conflict.
  class Operation < ActiveRecord::Base
    self.table_name = "billie_credit_operations"

    belongs_to :wallet, class_name: "BillieCredits::Wallet", inverse_of: :operations
    has_many :entries, class_name: "BillieCredits::Entry", inverse_of: :operation
  end
end
