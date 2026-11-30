module Finance
  class LearningRun < ActiveRecord::Base
    class Context < ActiveSupport::CurrentAttributes
      attribute :run
    end

    self.table_name = "finance_learning_runs"
    belongs_to :learning_scope, class_name: "Finance::LearningScope"
  end
end
