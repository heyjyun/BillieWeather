# Finance::Receivables::Scorers::Baseline reports confidence "insufficient_data" when a customer has
# too little history to score at all (aging-only risk, no probabilities) — the original
# finance_receivable_prediction_snapshots_confidence constraint only allowed low/medium/high and would
# have silently refused to snapshot that very common case. Receivables Intelligence 2.0's prediction
# coverage metric (spec section 11) needs those snapshots too, to count how much of the book has no
# model-based prediction yet.
class WidenReceivableSnapshotConfidence < ActiveRecord::Migration[8.1]
  def change
    remove_check_constraint :finance_receivable_prediction_snapshots, name: "finance_receivable_prediction_snapshots_confidence"
    change_column :finance_receivable_prediction_snapshots, :confidence, :string, limit: 20
    add_check_constraint :finance_receivable_prediction_snapshots, "confidence IN ('insufficient_data', 'low', 'medium', 'high')",
      name: "finance_receivable_prediction_snapshots_confidence"
  end
end
