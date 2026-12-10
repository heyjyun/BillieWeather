# What a settlement reversal needs to put an entry back exactly (PWA-199, docs/architecture/transaction-lifecycle.md §4):
#   final            the allocation was recorded as the bank's final posting of the entry
#   prior_lifecycle  the entry's bank_posting_status, settlement_status and reconciliation_status before its first
#                    settlement, carried from allocation to allocation
# Additive: two nullable columns, no default, no backfill. Existing rows keep NULL and reverse as before
# (back to awaiting the bank; completeness recomputed from the amounts). Rollback: drop both columns.
class AddLifecycleMemoryToSettlementAllocations < ActiveRecord::Migration[8.1]
  def change
    add_column :finance_settlement_allocations, :final, :boolean
    add_column :finance_settlement_allocations, :prior_lifecycle, :jsonb
  end
end
