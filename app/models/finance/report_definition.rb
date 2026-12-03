module Finance
  # A saved Reports 2.0 report or personal template (docs/architecture/reports-2.md). `definition` is the
  # backend-independent Report Definition JSON (schema billie-report/1), validated by
  # Finance::Reports::DefinitionValidator before it is stored. Deletes are soft (tombstones for sync);
  # `lock_version` makes a stale writer fail instead of silently overwriting a newer edit.
  class ReportDefinition < ActiveRecord::Base
    self.table_name = "finance_report_definitions"

    KINDS = %w[report template].freeze
    STATUSES = %w[draft saved].freeze
    ORIGINS = %w[system manual ai learned].freeze
    SCHEMA_VERSION = "billie-report/1".freeze
    MAX_BYTES = 262_144

    belongs_to :user
    has_many :snapshots, ->(definition) { where(user_id: definition.user_id) }, class_name: "Finance::ReportSnapshot", inverse_of: false
    has_many :exports, ->(definition) { where(user_id: definition.user_id) }, class_name: "Finance::ReportExport", inverse_of: false

    validates :uuid, presence: true, uniqueness: {scope: :user_id}
    validates :kind, inclusion: {in: KINDS}
    validates :status, inclusion: {in: STATUSES}
    validates :origin, inclusion: {in: ORIGINS}
    validates :title, presence: true, length: {maximum: 160}
    validates :schema_version, inclusion: {in: [SCHEMA_VERSION]}
    validate :definition_is_an_object

    before_validation { self.uuid ||= SecureRandom.uuid }

    scope :for_user, ->(user) { where(user_id: user.id) }
    scope :live, -> { where(deleted_at: nil) }
    scope :recent_first, -> { order(updated_at: :desc, id: :desc) }

    def soft_delete! = update!(deleted_at: Time.current)
    def deleted? = deleted_at.present?

    private

    def definition_is_an_object
      return errors.add(:definition, :invalid) unless definition.is_a?(Hash) && definition["schema"] == SCHEMA_VERSION
      errors.add(:definition, :too_long) if definition.to_json.bytesize > MAX_BYTES
    end
  end
end
