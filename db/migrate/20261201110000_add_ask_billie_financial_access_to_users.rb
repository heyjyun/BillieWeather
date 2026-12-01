# Ask Billie's account-level financial-data permission (docs/architecture/ask-billie-global.md).
# NULL = not configured (the first-use prompt is shown), "allowed" or "denied" once the person decides.
# Additive: two nullable columns and a check constraint that existing rows (all NULL) satisfy.
class AddAskBillieFinancialAccessToUsers < ActiveRecord::Migration[8.1]
  def change
    add_column :users, :ask_billie_financial_access, :string, limit: 10
    add_column :users, :ask_billie_financial_access_at, :datetime
    add_check_constraint :users, "ask_billie_financial_access IS NULL OR ask_billie_financial_access IN ('allowed', 'denied')",
      name: "users_ask_billie_financial_access_allowed"
  end
end
