# Additive. Crypto accounts are NOT a new account_type/account_subtype (that enum is shared with
# packages/finance-core/schema/financial-schema.json, owned by another in-flight session — see
# docs/architecture/accounts-redesign.md "Key constraint"). They reuse account_type="investment"
# (already class: asset, the correct financial nature) plus this independently-owned column, so the
# UI can still present "Crypto Exchange" / "Self-custody Wallet" / "Other Crypto Holdings" as
# first-class choices without extending the shared enum.
class AddCryptoKindToFinanceBankAccounts < ActiveRecord::Migration[8.1]
  KINDS = %w[exchange self_custody other].freeze

  def change
    add_column :finance_bank_accounts, :crypto_kind, :string, limit: 20
    add_check_constraint :finance_bank_accounts,
      "crypto_kind IS NULL OR crypto_kind IN (#{KINDS.map { |k| "'#{k}'" }.join(", ")})",
      name: "finance_bank_accounts_crypto_kind"
    add_check_constraint :finance_bank_accounts,
      "crypto_kind IS NULL OR account_type = 'investment'",
      name: "finance_bank_accounts_crypto_kind_requires_investment"
  end
end
