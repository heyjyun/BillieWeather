module Feedback
  # One person's report about one AI response (docs/architecture/universal-feedback.md). Owner-scoped:
  # every read goes through Report.owned_by(user). Every text field is untrusted data: it is stored and
  # shown as text, never interpolated into an instruction, a query or HTML.
  class Report < ActiveRecord::Base
    self.table_name = "feedback_reports"

    SURFACES = %w[ask_billie command insight].freeze
    SUBJECTS = {"ask_billie" => "assistant_message", "command" => "command_request", "insight" => "insight"}.freeze
    KINDS = %w[rating issue correction teach].freeze
    RATINGS = %w[helpful not_helpful].freeze
    FAILURE_TYPES = BillieCommand::ContributionQuestions::REASONS
    STATUSES = %w[submitted triaged validated rejected resolved withdrawn].freeze
    OPEN = %w[submitted triaged].freeze
    TRANSITIONS = {"submitted" => %w[triaged validated rejected withdrawn], "triaged" => %w[validated rejected withdrawn],
                   "validated" => %w[resolved withdrawn], "rejected" => %w[withdrawn], "resolved" => %w[withdrawn], "withdrawn" => []}.freeze
    ROOT_CAUSES = %w[nlp_instruction deterministic_parser entity_resolution retrieval financial_calculation extraction execution unknown].freeze
    SEVERITIES = %w[low medium high].freeze
    REWARD_STATUSES = %w[none quoted ineligible claimed issued rejected withdrawn].freeze
    CORRECTION_FIELDS = %w[entity category intent].freeze
    CORRECTION_SCOPES = %w[personal generalizable].freeze
    MAX_TEXT = 2000
    MAX_ATTACHMENTS = 3
    ATTACHMENT_TYPES = %w[image/png image/jpeg image/webp application/pdf text/plain].freeze
    MAX_ATTACHMENT_BYTES = 5.megabytes

    belongs_to :user
    has_many :events, -> { order(:created_at, :id) }, class_name: "Feedback::ReportEvent", inverse_of: :report, dependent: :delete_all
    has_many :learning_signals, class_name: "Feedback::LearningSignal", inverse_of: :report, dependent: :delete_all
    # Private service: Active Storage's own blob routes refuse these (config/initializers/private_active_storage.rb);
    # erasure purges synchronously so a withdrawn or deleted file never waits in a queue.
    has_many_attached :attachments, service: :private_database, dependent: false

    validates :surface, inclusion: {in: SURFACES}
    validates :subject_type, inclusion: {in: SUBJECTS.values}
    validates :subject_ref, presence: true, length: {maximum: 64}
    validates :kind, inclusion: {in: KINDS}
    validates :rating, inclusion: {in: RATINGS}, allow_nil: true
    validates :failure_type, inclusion: {in: FAILURE_TYPES}, allow_nil: true
    validates :status, inclusion: {in: STATUSES}
    validates :root_cause, inclusion: {in: ROOT_CAUSES}, allow_nil: true
    validates :severity, inclusion: {in: SEVERITIES}, allow_nil: true
    validates :reward_status, inclusion: {in: REWARD_STATUSES}
    validates :correction_scope, inclusion: {in: CORRECTION_SCOPES}, allow_nil: true
    validates :description, :expected_behavior, length: {maximum: MAX_TEXT}
    validate :attachments_allowed

    # Any deletion path (the owner's Delete, account deletion) erases files and leaves a content-free tombstone.
    # prepend: has_many_attached declares its attachments association (dependent: :destroy) above, and that
    # callback would otherwise run first and remove the attachment rows without purging: the blob and the bytes
    # in private storage stayed behind, and erase_attachments! then found nothing to erase (WS10).
    before_destroy :erase_attachments!, prepend: true
    before_destroy { Signals.tombstones!(self, "deleted") }

    scope :owned_by, ->(user) { where(user_id: user.id) }
    scope :open_reports, -> { where(withdrawn_at: nil) }

    def withdrawn? = status == "withdrawn"

    def erase_attachments!
      attachments.each(&:purge) if attachments.attached?
    end

    # What the owner may see about their own report. Diagnostics are the minimized snapshot they consented to;
    # reviewer identity and internal classification stay server-side.
    def owner_json(rewards:)
      {id: id, surface: surface, kind: kind, rating: rating, failure_type: failure_type, status: status,
       description: description, expected_behavior: expected_behavior, corrections: corrections,
       diagnostics_consent: diagnostics_consent, global_improvement_consent: global_improvement_consent,
       attachments: attachments.attached? ? attachments.map { |file| {filename: file.filename.to_s, byte_size: file.byte_size} } : [],
       history: events.map { |event| {status: event.to_status, at: event.created_at.iso8601} },
       created_at: created_at.iso8601, withdrawn_at: withdrawn_at&.iso8601}
        .merge((rewards && reward_eligible) ? {reward: {status: reward_status, potential: reward_quote&.fetch("potential", nil), items: reward_quote&.fetch("items", nil)}} : {})
    end

    private

    def attachments_allowed
      return unless attachments.attached?
      errors.add(:attachments, :too_many) if attachments.size > MAX_ATTACHMENTS
      attachments.each do |file|
        next if file.persisted?
        errors.add(:attachments, :content_type) unless ATTACHMENT_TYPES.include?(file.blob.content_type)
        errors.add(:attachments, :too_large) if file.blob.byte_size > MAX_ATTACHMENT_BYTES
      end
    end
  end
end
