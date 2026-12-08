module Finance
  module Materialization
    # Diagnostics: builds, repairs, verification and shadow differences. Never holds amounts or descriptions.
    class Event < ActiveRecord::Base
      self.table_name = "finance_materialization_events"
    end
  end
end
