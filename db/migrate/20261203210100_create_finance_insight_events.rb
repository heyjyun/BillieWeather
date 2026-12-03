# New table, justified rather than reused: Finance::LearningEvent (finance_learning_events) is a pure
# per-scope counter stream (cursor/quantity only, no entity id, no event-specific payload) that feeds
# the adaptive learning cadence — it cannot hold a timestamped, insight-scoped lifecycle timeline for
# the History/filtering UI (displayed, opened, evidence_reviewed, action_initiated/completed/failed,
# deferred, dismissed, restored, outcome_observed, outcome_verified). This table supplies that; the
# adaptive-learning signal itself still goes through LearningScope#record! as before, unchanged.
class CreateFinanceInsightEvents < ActiveRecord::Migration[8.1]
  KINDS = %w[displayed opened evidence_reviewed action_initiated action_completed action_failed
    deferred dismissed restored outcome_observed outcome_verified].freeze

  def change
    create_table :finance_insight_events do |t|
      t.references :user, null: false, foreign_key: {on_delete: :cascade}
      t.references :insight, null: false, foreign_key: {to_table: :finance_insights, on_delete: :cascade}
      t.string :kind, null: false
      t.jsonb :metadata, default: {}, null: false
      t.datetime :occurred_at, null: false

      t.timestamps
    end

    add_check_constraint :finance_insight_events,
      "kind IN (#{KINDS.map { |k| "'#{k}'" }.join(", ")})",
      name: "finance_insight_events_kind"
    add_index :finance_insight_events, [:user_id, :insight_id, :occurred_at], name: "index_finance_insight_events_on_user_and_insight"
    add_index :finance_insight_events, [:insight_id, :kind], name: "index_finance_insight_events_on_insight_and_kind"
  end
end
