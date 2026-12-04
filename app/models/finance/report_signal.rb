module Finance
  # Reports 2.0 learning signal (append-only). `explicit` separates a person's explicit approval or rejection
  # (saving, thumbs up/down, rejecting a generated report) from implicit usage (opening, exporting): an export is
  # never treated as approval. Unsupported requests are recorded as product-improvement candidates
  # (signal "unsupported_request" + capability code), never with the request text.
  class ReportSignal < ActiveRecord::Base
    self.table_name = "finance_report_signals"

    SIGNALS = %w[template_selected report_generated report_modified visualization_changed report_saved report_exported
      report_rejected feedback_positive feedback_negative unsupported_request].freeze
    EXPLICIT = %w[report_saved report_rejected feedback_positive feedback_negative].freeze
    PLATFORMS = %w[web macos windows ios android].freeze

    belongs_to :user

    validates :signal, inclusion: {in: SIGNALS}
    validates :platform, inclusion: {in: PLATFORMS}
    validates :request_fingerprint, format: {with: /\A[0-9a-f]{64}\z/}, allow_nil: true
    validates :level, inclusion: {in: 0..3}, allow_nil: true
    before_validation { self.explicit = EXPLICIT.include?(signal) }

    scope :for_user, ->(user) { where(user_id: user.id) }

    def readonly? = persisted? || super
  end
end
