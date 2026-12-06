module Feedback
  # Status history of one report. Actor is "user", "reviewer" or "system"; reasons are reviewer codes, never user text.
  class ReportEvent < ActiveRecord::Base
    self.table_name = "feedback_report_events"
    ACTORS = %w[user reviewer system].freeze
    belongs_to :report, class_name: "Feedback::Report", inverse_of: :events
    validates :to_status, inclusion: {in: Report::STATUSES}
    validates :actor, inclusion: {in: ACTORS}
    validates :reason, length: {maximum: 200}
  end
end
