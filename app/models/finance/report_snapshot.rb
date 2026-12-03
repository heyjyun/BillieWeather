module Finance
  # An immutable Reports 2.0 snapshot: the definition as run, its computed result, the period,
  # calculation version and exchange rates used, and a digest of the facts it was computed from.
  # A snapshot is never updated or silently regenerated; regenerating creates a new snapshot.
  class ReportSnapshot < ActiveRecord::Base
    self.table_name = "finance_report_snapshots"

    MAX_RESULT_BYTES = 4_194_304

    belongs_to :user
    belongs_to :report_definition, class_name: "Finance::ReportDefinition", optional: true
    has_many :exports, ->(snapshot) { where(user_id: snapshot.user_id) }, class_name: "Finance::ReportExport", inverse_of: false

    validates :uuid, presence: true, uniqueness: {scope: :user_id}
    validates :title, presence: true, length: {maximum: 160}
    validates :period_end, :generated_at, presence: true
    validates :currency, format: {with: /\A[A-Z]{3}\z/}
    validates :calculation_version, presence: true, length: {maximum: 40}
    validates :facts_digest, format: {with: /\A[0-9a-f]{64}\z/}
    validate :same_owner
    validate :result_size

    before_validation { self.uuid ||= SecureRandom.uuid }

    scope :for_user, ->(user) { where(user_id: user.id) }
    scope :recent_first, -> { order(generated_at: :desc, id: :desc) }

    def readonly? = persisted? || super

    private

    def same_owner
      errors.add(:report_definition, :invalid) if report_definition && report_definition.user_id != user_id
    end

    def result_size
      errors.add(:result, :too_long) if result.to_json.bytesize > MAX_RESULT_BYTES
    end
  end
end
