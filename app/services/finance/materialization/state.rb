module Finance
  module Materialization
    # One row per owner whose facts have been built. Written only by the Refresher, under its lock.
    class State < ActiveRecord::Base
      self.table_name = "finance_materialization_states"
    end
  end
end
