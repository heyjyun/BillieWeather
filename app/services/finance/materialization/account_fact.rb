module Finance
  module Materialization
    # Posted sums of one account, denomination and booking month (Facts.account_select).
    class AccountFact < ActiveRecord::Base
      self.table_name = "finance_account_period_facts"
    end
  end
end
