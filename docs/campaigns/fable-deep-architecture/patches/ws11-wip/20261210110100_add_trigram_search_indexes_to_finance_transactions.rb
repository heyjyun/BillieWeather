# PREPARED, NOT APPLIED (PWA-080, Fable deep architecture WS11): enabling the pg_trgm extension is an owner decision
# (docs/campaigns/fable-deep-architecture/workstreams/WS11.md, "Owner decisions"). To apply it, copy this file to
# db/migrate/ unchanged and run db:migrate; ops/migration_safety.rb sends it to review because of enable_extension.
#
# The Transactions page search is `description ILIKE '%term%' OR original_description ILIKE ... OR note ILIKE ...`
# within one person's live entries. A leading wildcard cannot use a B-tree index, so PostgreSQL reads every live
# entry of that person. Trigram GIN indexes on the three columns let it answer each ILIKE with a bitmap of the
# matching rows (terms of three or more characters), then keep that person's rows.
#
# Additive: one extension (pg_trgm, a trusted contrib extension available on Neon and PostgreSQL 13+) and three
# indexes built CONCURRENTLY, so finance_transactions is never locked against writes while they build. `note` is
# mostly NULL; its index stays small. Rollback: drop the three indexes and the extension (nothing else uses it).
class AddTrigramSearchIndexesToFinanceTransactions < ActiveRecord::Migration[8.1]
  disable_ddl_transaction!

  def change
    enable_extension "pg_trgm"
    add_index :finance_transactions, :description, name: "index_finance_transactions_on_description_trgm",
      using: :gin, opclass: :gin_trgm_ops, algorithm: :concurrently, if_not_exists: true
    add_index :finance_transactions, :original_description, name: "index_finance_transactions_on_original_description_trgm",
      using: :gin, opclass: :gin_trgm_ops, algorithm: :concurrently, if_not_exists: true
    add_index :finance_transactions, :note, name: "index_finance_transactions_on_note_trgm",
      using: :gin, opclass: :gin_trgm_ops, where: "note IS NOT NULL", algorithm: :concurrently, if_not_exists: true
  end
end
