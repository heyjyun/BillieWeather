# Reports 2.0 learning loop (docs/architecture/reports-2.md §Learning): an append-only, owner-scoped record of
# report usage signals (template selected, report generated/modified/saved/exported/rejected, visualization
# changed, explicit positive/negative feedback) and of unsupported report requests (product-improvement
# candidates). Additive only.
#
# Not reused, and why: Finance::LearningEvent counts categorization evidence per learning scope with a fixed
# categorization vocabulary; Finance::AssistantFeedback is profile JSON for insight/suggestion state. Neither
# can hold report-structure signals without changing their meaning. No raw request text is stored: only a
# sha256 fingerprint of the normalized request, so repeated similar requests can be recognized.
class CreateReportSignals < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_report_signals do |t|
      t.bigint :user_id, null: false
      t.string :signal, limit: 32, null: false
      t.boolean :explicit, null: false, default: false
      t.string :template_key, limit: 64
      t.uuid :report_uuid
      t.string :visualization, limit: 32
      t.string :format, limit: 8
      t.string :request_fingerprint, limit: 64
      t.integer :level
      t.string :capability, limit: 64
      t.string :platform, limit: 16, null: false, default: "web"
      t.datetime :created_at, null: false
    end
    add_foreign_key :finance_report_signals, :users, on_delete: :cascade
    add_index :finance_report_signals, [:user_id, :created_at]
    add_index :finance_report_signals, [:user_id, :request_fingerprint], where: "request_fingerprint IS NOT NULL", name: "index_finance_report_signals_owner_fingerprint"
    add_check_constraint :finance_report_signals,
      "signal IN ('template_selected','report_generated','report_modified','visualization_changed','report_saved','report_exported','report_rejected','feedback_positive','feedback_negative','unsupported_request')",
      name: "finance_report_signals_signal"
    add_check_constraint :finance_report_signals, "level IS NULL OR level BETWEEN 0 AND 3", name: "finance_report_signals_level"
    add_check_constraint :finance_report_signals, "platform IN ('web','macos','windows','ios','android')", name: "finance_report_signals_platform"
  end
end
