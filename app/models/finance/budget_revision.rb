module Finance
  # Budget revision history (Budget spec §12 "distinguish original plans from subsequent adjustments", §22
  # revision history). Each committed plan change made through Finance::BudgetActions stores one row with the
  # before/after plan snapshot, the operation, who made it and why. Rows are append-only: never edited, and
  # removed only with their budget.
  class BudgetRevision < ActiveRecord::Base
    self.table_name = "finance_budget_revisions"

    belongs_to :budget, class_name: "Finance::Budget", inverse_of: :revisions
    belongs_to :changed_by, class_name: "User"

    # Matches the form's maxlength=255 (finding S1): the column itself has no SQL limit.
    validates :reason, length: {maximum: 255}, allow_nil: true

    before_update { raise ActiveRecord::ReadOnlyRecord, "budget revisions are append-only" }

    scope :chronological, -> { reorder(:id) }
    scope :automated, -> { where("reason LIKE ?", "#{BudgetLifecycle::AUTOMATION_PREFIX}%") }

    def operation = snapshot.to_h["operation"]
    def before = snapshot.to_h["before"] || {}
    def after = snapshot.to_h["after"] || {}

    # A deterministic application rule (scheduled start, end passed, rollover) rather than the person.
    def automated? = reason.to_s.start_with?(BudgetLifecycle::AUTOMATION_PREFIX)

    # Fields whose value differs between before and after (top-level plan keys).
    def changed_fields
      (before.keys | after.keys).reject { |key| before[key] == after[key] }.sort
    end

    def self.describe(revision)
      {id: revision.id, operation: revision.operation, at: revision.created_at, reason: revision.reason, automated: revision.automated?,
       changed_by_id: revision.changed_by_id, fields: revision.changed_fields,
       before: revision.before.slice(*revision.changed_fields), after: revision.after.slice(*revision.changed_fields)}
    end
  end
end
