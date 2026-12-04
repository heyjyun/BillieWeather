module BillieCredits
  # A hold for one task: held -> settled | released | expired. Its allocation over grants is its
  # reserve lines, in consumption order.
  class Reservation < ActiveRecord::Base
    self.table_name = "billie_credit_reservations"

    STATUSES = %w[held settled released expired].freeze

    belongs_to :wallet, class_name: "BillieCredits::Wallet", inverse_of: :reservations
    has_many :entries, class_name: "BillieCredits::Entry", inverse_of: :reservation

    validates :status, inclusion: {in: STATUSES}

    scope :held, -> { where(status: "held") }

    def held? = status == "held"
  end
end
