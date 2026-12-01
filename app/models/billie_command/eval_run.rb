module BillieCommand
  # One evaluation of a subject (a route, a rule set or one rule) over a corpus split (Evals::Runner).
  class EvalRun < ActiveRecord::Base
    self.table_name = "billie_command_eval_runs"
    validates :corpus_version, :split, :subject, :status, :started_at, presence: true
  end
end
