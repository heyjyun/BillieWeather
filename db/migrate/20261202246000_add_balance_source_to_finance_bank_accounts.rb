# Additive (spec §12.1 "Internal Balance Metadata"). Distinguishes a default zero (nobody typed
# anything) from a verified manual entry, a statement import, a bank sync, or a calculated market
# valuation (crypto/brokerage), so Financial Overview / AI Insight / Cash Flow Forecast never present
# an unverified default as a confirmed fact. Existing rows all predate this column and were created
# through a flow that always required an explicit opening balance, so they backfill to "manual" — the
# only one of the five that is a safe default for data this migration cannot see provenance for.
class AddBalanceSourceToFinanceBankAccounts < ActiveRecord::Migration[8.1]
  SOURCES = %w[default manual statement_import bank_sync calculated].freeze

  def change
    add_column :finance_bank_accounts, :balance_source, :string, limit: 20, default: "manual", null: false
    add_check_constraint :finance_bank_accounts,
      "balance_source IN (#{SOURCES.map { |s| "'#{s}'" }.join(", ")})",
      name: "finance_bank_accounts_balance_source"
  end
end
