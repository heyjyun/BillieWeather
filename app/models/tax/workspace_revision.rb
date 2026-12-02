module Tax
  # One saved revision of a person's Tax workspace (table tax_workspace_revisions). Append-only: rows are only
  # inserted (Tax::WorkspaceStore) and removed with the account, the person's financial data, or by pruning the
  # oldest beyond Tax::WorkspaceStore::KEEP_REVISIONS. Each row carries the document's digest and a hash chain
  # over the previous revision, so Tax::WorkspaceStore#verify detects a rewritten or missing revision.
  #
  # origin: "app" (a change made in BillieWeather), "migration" (copied from the interim finance_insights storage
  # by migration 20261203120000), "restore" (an older revision restored as a new one).
  class WorkspaceRevision < ActiveRecord::Base
    self.table_name = "tax_workspace_revisions"
    ORIGINS = %w[app migration restore].freeze

    belongs_to :workspace, class_name: "Tax::WorkspaceRecord", foreign_key: :tax_workspace_id, inverse_of: :revisions
    belongs_to :user

    scope :latest_first, -> { order(revision: :desc) }

    validates :revision, numericality: {only_integer: true, greater_than: 0}
    validates :action, presence: true, length: {maximum: 60}
    validates :origin, inclusion: {in: ORIGINS}
    validates :document_digest, :chain_digest, format: {with: /\A\h{64}\z/}
    validate :user_matches_workspace

    def readonly? = persisted?

    def saved_at = created_at

    private

    def user_matches_workspace
      errors.add(:user, :invalid) if workspace && workspace.user_id != user_id
    end
  end
end
