require "digest"
require "json"

module Tax
  # The current Tax workspace of one account (table tax_workspaces; docs/architecture/tax-department.md,
  # "Data architecture"). One row per account, replaced on every save by Tax::WorkspaceStore, which also appends
  # the same document to tax_workspace_revisions. The document is plain, format-versioned JSON
  # (packages/tax-knowledge/schema/workspace.schema.json) so another backend can read it unchanged.
  class WorkspaceRecord < ActiveRecord::Base
    self.table_name = "tax_workspaces"

    belongs_to :user
    has_many :revisions, class_name: "Tax::WorkspaceRevision", foreign_key: :tax_workspace_id, inverse_of: :workspace, dependent: :delete_all

    validates :revision, numericality: {only_integer: true, greater_than_or_equal_to: 0}
    validates :document_digest, :chain_digest, format: {with: /\A\h{64}\z/}
    validate :document_is_a_workspace

    # SHA-256 of the canonical JSON (keys sorted at every level), so the digest survives jsonb key reordering.
    # The migration 20261203120000 computes the same digest.
    def self.digest(document) = Digest::SHA256.hexdigest(JSON.generate(canonical(document)))

    def self.chain(parent, digest) = Digest::SHA256.hexdigest("#{parent}:#{digest}")

    def self.canonical(value)
      case value
      when Hash then value.keys.sort_by(&:to_s).to_h { |key| [key.to_s, canonical(value[key])] }
      when Array then value.map { |item| canonical(item) }
      else value
      end
    end

    private

    def document_is_a_workspace
      errors.add(:document, :invalid) unless document.is_a?(Hash) && document["format"] == Workspace::FORMAT && document["revision"].to_i == revision
    end
  end
end
