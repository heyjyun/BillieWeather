module Finance
  # Export history for Reports 2.0: what was downloaded, in which format, how large, and its digest.
  # The file itself is never stored; re-export regenerates it from the snapshot or live definition.
  class ReportExport < ActiveRecord::Base
    self.table_name = "finance_report_exports"

    FORMATS = %w[pdf xlsx csv png svg html json docx pptx zip].freeze
    SCOPES = %w[report block].freeze
    STATUSES = %w[completed failed].freeze
    PLATFORMS = %w[web macos windows ios android].freeze

    belongs_to :user
    belongs_to :report_definition, class_name: "Finance::ReportDefinition", optional: true
    belongs_to :report_snapshot, class_name: "Finance::ReportSnapshot", optional: true

    validates :uuid, presence: true, uniqueness: {scope: :user_id}
    validates :format, inclusion: {in: FORMATS}
    validates :scope, inclusion: {in: SCOPES}
    validates :status, inclusion: {in: STATUSES}
    validates :platform, inclusion: {in: PLATFORMS}
    validates :title, presence: true, length: {maximum: 160}
    validates :filename, presence: true, length: {maximum: 200}
    validates :byte_size, numericality: {greater_than_or_equal_to: 0}, allow_nil: true
    validates :sha256, format: {with: /\A[0-9a-f]{64}\z/}, allow_nil: true
    validate :same_owner

    before_validation { self.uuid ||= SecureRandom.uuid }

    scope :for_user, ->(user) { where(user_id: user.id) }
    scope :recent_first, -> { order(created_at: :desc, id: :desc) }

    def readonly? = persisted? || super

    private

    def same_owner
      errors.add(:report_definition, :invalid) if report_definition && report_definition.user_id != user_id
      errors.add(:report_snapshot, :invalid) if report_snapshot && report_snapshot.user_id != user_id
    end
  end
end
