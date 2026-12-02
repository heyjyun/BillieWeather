require "digest"
require "json"

# Tax Department storage (docs/architecture/tax-department.md, "Data architecture"): dedicated tables replace the
# interim `finance_insights` rows of kind "tax_workspace".
#
#   tax_workspaces           one row per account: the current workspace document, its revision and digests
#   tax_workspace_revisions  append-only history; each revision's document, its SHA-256 digest and a hash chain
#                            (chain_digest = SHA-256(parent chain_digest + ":" + document_digest)) so any
#                            rewritten or missing revision is detectable (Tax::WorkspaceStore#verify)
#
# Additive: the existing finance_insights rows are COPIED (oldest first, same revision numbers, timestamps kept)
# and left in place, so rolling back this migration restores the previous storage with nothing lost. A later,
# separately reviewed migration may remove the copied rows after reconciliation (bin/rails tax:storage:reconcile).
class CreateTaxDomain < ActiveRecord::Migration[8.1]
  def change
    create_table :tax_workspaces do |t|
      t.references :user, null: false, foreign_key: {on_delete: :cascade}, index: {unique: true}
      t.integer :format, null: false, default: 1
      t.integer :revision, null: false, default: 0
      t.jsonb :document, null: false, default: {}
      t.string :document_digest, null: false, limit: 64
      t.string :chain_digest, null: false, limit: 64
      t.timestamps
    end
    add_check_constraint :tax_workspaces, "revision >= 0", name: "tax_workspaces_revision_non_negative"

    create_table :tax_workspace_revisions do |t|
      t.references :tax_workspace, null: false, foreign_key: {on_delete: :cascade}, index: false
      t.references :user, null: false, foreign_key: {on_delete: :cascade}, index: false
      t.integer :revision, null: false
      t.integer :format, null: false, default: 1
      t.string :action, null: false, limit: 60
      t.string :origin, null: false, limit: 20, default: "app"
      t.jsonb :document, null: false
      t.string :document_digest, null: false, limit: 64
      t.string :parent_chain_digest, limit: 64
      t.string :chain_digest, null: false, limit: 64
      t.datetime :created_at, null: false
    end
    add_index :tax_workspace_revisions, [:tax_workspace_id, :revision], unique: true, name: "index_tax_workspace_revisions_on_workspace_and_revision"
    add_index :tax_workspace_revisions, [:user_id, :revision], name: "index_tax_workspace_revisions_on_user_and_revision"
    add_check_constraint :tax_workspace_revisions, "revision > 0", name: "tax_workspace_revisions_revision_positive"
    add_check_constraint :tax_workspace_revisions, "origin IN ('app', 'migration', 'restore')", name: "tax_workspace_revisions_origin"

    reversible { |direction| direction.up { copy_interim_rows } }
  end

  private

  # Plain SQL rows, not application models, so this migration keeps working when the models change.
  def copy_interim_rows
    rows = connection.select_all(<<~SQL).to_a
      SELECT id, user_id, content, generated_at FROM finance_insights
      WHERE kind = 'tax_workspace' ORDER BY user_id, generated_at, id
    SQL
    rows.group_by { |row| row["user_id"] }.each do |user_id, user_rows|
      # One document per revision number: if a revision number repeats, the newest row wins (the store's row lock
      # prevents this; it is handled anyway). Revisions are written in ascending order.
      by_revision = {}
      user_rows.each do |row|
        document = row["content"].is_a?(String) ? JSON.parse(row["content"]) : row["content"]
        next unless document.is_a?(Hash) && document["format"].to_i == 1 && document["revision"].to_i.positive?
        by_revision[document["revision"].to_i] = [document, row["generated_at"]]
      end
      next if by_revision.empty?

      chain = nil
      revisions = by_revision.keys.sort.map do |number|
        document, at = by_revision.fetch(number)
        digest = self.class.digest(document)
        parent = chain
        chain = Digest::SHA256.hexdigest("#{parent}:#{digest}")
        {number: number, document: document, at: at, digest: digest, parent: parent, chain: chain}
      end
      first = revisions.first
      last = revisions.last
      workspace_id = insert_returning_id("tax_workspaces", "user_id" => user_id, "format" => 1, "revision" => last[:number],
        "document" => JSON.generate(last[:document]), "document_digest" => last[:digest], "chain_digest" => last[:chain],
        "created_at" => first[:at], "updated_at" => last[:at])
      revisions.each do |row|
        insert_returning_id("tax_workspace_revisions", "tax_workspace_id" => workspace_id, "user_id" => user_id, "revision" => row[:number], "format" => 1,
          "action" => row[:document].dig("meta", "action").to_s.first(60).presence || "migrated", "origin" => "migration",
          "document" => JSON.generate(row[:document]), "document_digest" => row[:digest], "parent_chain_digest" => row[:parent],
          "chain_digest" => row[:chain], "created_at" => row[:at])
      end
    end
  end

  def insert_returning_id(table, values)
    db = connection
    columns = values.keys.map { |key| db.quote_column_name(key) }.join(", ")
    literals = values.map { |key, value| value.nil? ? "NULL" : ((key == "document") ? "#{db.quote(value)}::jsonb" : db.quote(value)) }.join(", ")
    db.select_value("INSERT INTO #{db.quote_table_name(table)} (#{columns}) VALUES (#{literals}) RETURNING id")
  end

  # Canonical JSON (keys sorted at every level) → SHA-256. Must match Tax::WorkspaceRecord.digest.
  def self.digest(document) = Digest::SHA256.hexdigest(JSON.generate(canonical(document)))

  def self.canonical(value)
    case value
    when Hash then value.keys.sort_by(&:to_s).to_h { |key| [key.to_s, canonical(value[key])] }
    when Array then value.map { |item| canonical(item) }
    else value
    end
  end
end
