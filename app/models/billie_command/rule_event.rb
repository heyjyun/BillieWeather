module BillieCommand
  # One lifecycle transition of a rule, with its reason and evidence (append-only history).
  class RuleEvent < ActiveRecord::Base
    self.table_name = "billie_command_rule_events"
    ACTIONS = %w[created evaluated shadowed promoted activated rolled_back disabled retired restored].freeze

    belongs_to :rule, class_name: "BillieCommand::Rule"
    validates :action, inclusion: {in: ACTIONS}
  end
end
