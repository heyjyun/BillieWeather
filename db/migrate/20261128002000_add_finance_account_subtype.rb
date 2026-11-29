# Additive: a refined account type (term deposit, retirement, mortgage, auto loan, personal loan, custom)
# stored beside the unchanged base type. Existing accounts keep a NULL subtype and their exact meaning.
class AddFinanceAccountSubtype < ActiveRecord::Migration[8.1]
  PAIRS = {
    "term_deposit" => "savings", "retirement" => "investment", "mortgage" => "loan",
    "auto_loan" => "loan", "personal_loan" => "loan", "custom" => "other"
  }.freeze

  def change
    add_column :finance_bank_accounts, :account_subtype, :string
    pairs = PAIRS.map { |subtype, base| "(account_subtype = '#{subtype}' AND account_type = '#{base}')" }.join(" OR ")
    add_check_constraint :finance_bank_accounts, "account_subtype IS NULL OR #{pairs}", name: "finance_bank_accounts_subtype"
  end
end
