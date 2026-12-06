module Feedback
  # A structured learning signal derived from one report (docs/architecture/feedback-signals.md, schema
  # feedback-signal/1). "personal": the owner's own correction, emitted at submission, tenant-isolated.
  # "global": a sanitized, de-identified generalizable pattern, emitted only after validation, with the
  # separate global-improvement consent and a passing privacy check. Consumers (the learning lane) read pending
  # rows and mark them consumed; withdrawal or deletion removes the rows and leaves a Feedback::Tombstone so
  # anything derived from them can be erased too.
  class LearningSignal < ActiveRecord::Base
    self.table_name = "feedback_learning_signals"
    SCHEMA_VERSION = "feedback-signal/1"
    KINDS = %w[intent_correction entity_correction classification_correction context_gap reasoning_error
      extraction_error action_correction unhelpful_response].freeze
    SCOPES = %w[personal global].freeze

    belongs_to :report, class_name: "Feedback::Report", inverse_of: :learning_signals
    belongs_to :user
    validates :schema_version, inclusion: {in: [SCHEMA_VERSION]}
    validates :kind, inclusion: {in: KINDS}
    validates :scope, inclusion: {in: SCOPES}

    scope :pending, -> { where(consumed_at: nil).order(:created_at, :id) }

    def consume!(consumer)
      raise ArgumentError, "consumer" unless consumer.to_s.match?(/\A[a-z0-9_.:-]{1,40}\z/)
      self.class.where(id: id, consumed_at: nil).update_all(consumed_at: Time.current, consumer: consumer.to_s) == 1
    end
  end
end
