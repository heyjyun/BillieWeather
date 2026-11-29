module Ai
  # Stable, provider-independent skill IDs. The capability registry supplies the allowed tools.
  # Skill selection can only narrow the user's normal permissions.
  module Skills
    CAPABILITIES = {
      "billie-query" => "financial_query", "billie-classify" => "classification",
      "billie-deduplicate" => "deduplication", "billie-import" => "statement_import",
      "billie-reconcile" => "reconciliation", "billie-audit" => "audit", "billie-forecast" => "forecast",
      "billie-budget" => "budgets", "billie-recurring" => "recurring", "billie-report" => "reporting",
      "billie-tax" => "tax", "billie-memory" => "memory", "billie-settings" => "settings"
    }.freeze

    def self.tools_for(id)
      capability = CAPABILITIES.fetch(id) { raise Error, :unsupported }
      Tools::CAPABILITIES.fetch(capability).fetch(:tools)
    end
  end
end
