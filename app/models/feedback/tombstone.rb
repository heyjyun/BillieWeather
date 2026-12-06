module Feedback
  # Content-free record that a report (and its learning signal, if any) was withdrawn or deleted.
  class Tombstone < ActiveRecord::Base
    self.table_name = "feedback_tombstones"
    REASONS = %w[withdrawn deleted].freeze
    validates :reason, inclusion: {in: REASONS}
  end
end
