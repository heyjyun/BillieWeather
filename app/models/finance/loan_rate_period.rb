module Finance
  class LoanRatePeriod < ActiveRecord::Base
    self.table_name = "finance_loan_rate_periods"

    belongs_to :profile, class_name: "Finance::LoanServicingProfile"
  end
end
