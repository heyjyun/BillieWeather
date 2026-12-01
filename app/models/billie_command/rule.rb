module BillieCommand
  # A versioned, declarative System 1 rule (SystemOne::RuleDefinition validates its data). Rules are data:
  # literal keywords, slot names and constraints only, never regular expressions or code.
  #
  # Lifecycle: candidate → evaluating → shadow → eligible → active; any → disabled; active → retired when a
  # newer version of the same rule_key is activated. Every transition is a RuleEvent (Learning::RuleLifecycle).
  class Rule < ActiveRecord::Base
    self.table_name = "billie_command_rules"

    STATUSES = %w[candidate evaluating shadow eligible active disabled retired].freeze
    RISK_CLASSES = %w[read low medium high].freeze

    has_many :events, class_name: "BillieCommand::RuleEvent", dependent: :delete_all
    has_many :shadow_results, class_name: "BillieCommand::ShadowResult", dependent: :delete_all

    validates :rule_key, :intent, :status, :definition_digest, presence: true
    validates :status, inclusion: {in: STATUSES}
    validates :risk_class, inclusion: {in: RISK_CLASSES}
    validates :version, numericality: {only_integer: true, greater_than: 0}

    scope :active, -> { where(status: "active") }
    scope :shadowing, -> { where(status: "shadow") }

    def label = "#{rule_key} v#{version}"
  end
end
