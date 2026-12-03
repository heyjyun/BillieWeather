# Additive. AI Insight 2.0: every insight becomes a persistent, individually identifiable card
# (priority, evidence, impact, freshness, generation metadata, feedback/action/outcome lifecycle)
# instead of an unstructured content blob. All columns are defaulted so every existing row (and any
# row an older code path still inserts) stays valid without a backfill.
class AddInsightCardFieldsToFinanceInsights < ActiveRecord::Migration[8.1]
  PRIORITIES = %w[high medium low].freeze
  # new: generated, not yet opened. reviewed: opened/evidence seen. action_initiated/completed/failed:
  # the recommended action was acted on. deferred/dismissed/restored: explicit "Later"/"Dismiss"/undo.
  ACTION_STATES = %w[new reviewed action_initiated action_completed action_failed deferred dismissed restored].freeze
  # pending: too soon or no follow-up data yet. observed: later financial data is available but not yet
  # attributed. verified: a measurable, attributable outcome was confirmed. Never inferred from dismissal
  # or inactivity — callers must not write "verified" without supporting data.
  OUTCOME_STATES = %w[pending observed verified].freeze

  def change
    add_column :finance_insights, :category, :string, limit: 40
    add_column :finance_insights, :priority, :string, limit: 10, default: "medium", null: false
    add_column :finance_insights, :confidence, :decimal, precision: 5, scale: 4
    add_column :finance_insights, :evidence, :jsonb, default: {}, null: false
    add_column :finance_insights, :impact, :jsonb, default: {}, null: false
    add_column :finance_insights, :data_freshness, :jsonb, default: {}, null: false
    add_column :finance_insights, :generation_meta, :jsonb, default: {}, null: false
    add_column :finance_insights, :action_state, :string, limit: 20, default: "new", null: false
    add_column :finance_insights, :outcome_state, :string, limit: 20, default: "pending", null: false

    add_check_constraint :finance_insights,
      "priority IN (#{PRIORITIES.map { |p| "'#{p}'" }.join(", ")})",
      name: "finance_insights_priority"
    add_check_constraint :finance_insights,
      "action_state IN (#{ACTION_STATES.map { |s| "'#{s}'" }.join(", ")})",
      name: "finance_insights_action_state"
    add_check_constraint :finance_insights,
      "outcome_state IN (#{OUTCOME_STATES.map { |s| "'#{s}'" }.join(", ")})",
      name: "finance_insights_outcome_state"
    add_check_constraint :finance_insights,
      "confidence IS NULL OR (confidence >= 0 AND confidence <= 1)",
      name: "finance_insights_confidence_range"

    add_index :finance_insights, [:user_id, :action_state, :generated_at], name: "index_finance_insights_on_user_id_and_action_state"
    add_index :finance_insights, [:user_id, :priority, :generated_at], name: "index_finance_insights_on_user_id_and_priority"
  end
end
