# Two foreign keys without an index on the referencing side (PWA-018, Fable deep architecture WS11). Additive only.
#
#   finance_journal_lines (account_currency_ledger_id, user_id) → finance_account_currency_ledgers (id, user_id)
#   finance_settlements source_statement_id → finance_statements (ON DELETE SET NULL)
#
# Without them, deleting a currency ledger or a statement checks the referencing table by sequential scan (once per
# deleted row), and per-ledger journal reads cannot use an index. Both are partial (most rows have no ledger or no
# source statement) and built CONCURRENTLY so that neither table is locked against writes while they build.
# Rollback: drop the two indexes.
class IndexUnindexedFinanceForeignKeys < ActiveRecord::Migration[8.1]
  disable_ddl_transaction!

  def change
    add_index :finance_journal_lines, [:account_currency_ledger_id, :user_id],
      name: "index_finance_journal_lines_on_currency_ledger_owner",
      where: "account_currency_ledger_id IS NOT NULL", algorithm: :concurrently, if_not_exists: true
    add_index :finance_settlements, :source_statement_id,
      name: "index_finance_settlements_on_source_statement_id",
      where: "source_statement_id IS NOT NULL", algorithm: :concurrently, if_not_exists: true
  end
end
