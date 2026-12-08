module Finance
  module Materialization
    # Basis sums of one account, booking month, denomination, kind and category (Facts.flow_select).
    class FlowFact < ActiveRecord::Base
      self.table_name = "finance_flow_period_facts"
    end
  end
end
