module BillieCommand
  # A side-effect-free comparison of a shadow rule with the authoritative interpretation. No text.
  class ShadowResult < ActiveRecord::Base
    self.table_name = "billie_command_shadow_results"
    OUTCOMES = %w[agree differ abstain].freeze

    belongs_to :rule, class_name: "BillieCommand::Rule"
    validates :outcome, inclusion: {in: OUTCOMES}
  end
end
