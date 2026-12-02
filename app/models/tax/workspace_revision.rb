module Tax
  # One saved revision of a person's Tax workspace document (Tax::Workspace). Append-only: every save is a new
  # row, so the newest row is the current workspace and older rows are its history (Tax Profile › History).
  #
  # Storage note (docs/architecture/tax-department.md, decision D1): the rows live in `finance_insights` under
  # kind "tax_workspace" because no new table could be added while db/schema.rb was claimed by another session.
  # Every existing finance_insights query filters by kind ("general"/"tax"), and deleting an account or its
  # financial data already removes these rows (User has_many :finance_insights, dependent: :destroy). Moving to
  # dedicated tables later only replaces this class and Tax::WorkspaceStore.
  class WorkspaceRevision < ActiveRecord::Base
    self.table_name = "finance_insights"
    KIND = "tax_workspace"
    SOURCE = "workspace"

    belongs_to :user

    default_scope { where(kind: KIND) }
    scope :latest_first, -> { order(generated_at: :desc, id: :desc) }

    validates :kind, inclusion: {in: [KIND]}
    validates :source, inclusion: {in: [SOURCE]}
    validates :generated_at, presence: true
    validate :content_is_a_workspace

    after_initialize { self.kind ||= KIND; self.source ||= SOURCE }

    def revision = content.is_a?(Hash) ? content["revision"].to_i : 0

    def action = content.is_a?(Hash) ? content.dig("meta", "action") : nil

    private

    def content_is_a_workspace
      errors.add(:content, :invalid) unless content.is_a?(Hash) && content["format"] == Workspace::FORMAT
    end
  end
end
