module Finance
  class LoanServicingProfile < ActiveRecord::Base
    self.table_name = "finance_loan_servicing_profiles"

    belongs_to :bank_account, class_name: "Finance::BankAccount"
    has_many :rate_periods, class_name: "Finance::LoanRatePeriod", foreign_key: :profile_id, dependent: :delete_all
  end
end
