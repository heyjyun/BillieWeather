# Fixed Assets redesign, Phase 2: loan terms, financing scenarios, shared loans and disposal method.
# Additive only. A loan stays a loan account (finance_bank_accounts); its terms are one optional row beside it.
# Simulations are stored apart from every real record. The one-asset-per-loan index is replaced by a
# one-link-per-(asset, loan) index so a loan can be shared, with an optional allocation; no row changes.
class FixedAssetsRedesignPhase2 < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_loan_terms do |t|
      t.bigint :user_id, null: false
      t.bigint :bank_account_id, null: false
      t.string :lender, limit: 100
      t.string :loan_type, limit: 30
      t.decimal :original_principal, precision: 15, scale: 2
      t.decimal :contractual_rate, precision: 9, scale: 6
      t.decimal :apr, precision: 9, scale: 6
      t.string :rate_type, limit: 10
      t.string :payment_frequency, limit: 20
      t.decimal :scheduled_payment, precision: 15, scale: 2
      t.date :origination_on
      t.date :maturity_on
      t.date :next_payment_on
      t.integer :term_months
      t.integer :interest_only_months
      t.decimal :balloon_amount, precision: 15, scale: 2
      t.decimal :fees, precision: 15, scale: 2
      t.string :prepayment_terms, limit: 200
      t.string :collateral, limit: 200
      t.string :status, limit: 20, null: false, default: "active"
      t.text :note
      t.timestamps
    end
    add_index :finance_loan_terms, [:user_id, :bank_account_id], unique: true
    add_foreign_key :finance_loan_terms, :users, on_delete: :cascade
    add_foreign_key :finance_loan_terms, :finance_bank_accounts, column: [:bank_account_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_loan_terms_account_owner"
    add_check_constraint :finance_loan_terms, "status IN ('active','paid_off','refinanced','closed')", name: "finance_loan_terms_status"
    add_check_constraint :finance_loan_terms, "rate_type IS NULL OR rate_type IN ('fixed','variable')", name: "finance_loan_terms_rate_type"
    add_check_constraint :finance_loan_terms, "payment_frequency IS NULL OR payment_frequency IN ('weekly','biweekly','semimonthly','monthly','quarterly','annually')", name: "finance_loan_terms_frequency"
    add_check_constraint :finance_loan_terms, "(contractual_rate IS NULL OR contractual_rate >= 0 AND contractual_rate < 100) AND (apr IS NULL OR apr >= 0 AND apr < 100)", name: "finance_loan_terms_rates"
    add_check_constraint :finance_loan_terms, "(original_principal IS NULL OR original_principal >= 0) AND (scheduled_payment IS NULL OR scheduled_payment >= 0) AND (fees IS NULL OR fees >= 0) AND (balloon_amount IS NULL OR balloon_amount >= 0)", name: "finance_loan_terms_amounts"
    add_check_constraint :finance_loan_terms, "(term_months IS NULL OR term_months BETWEEN 1 AND 1200) AND (interest_only_months IS NULL OR interest_only_months BETWEEN 0 AND 1200)", name: "finance_loan_terms_terms"

    create_table :finance_financing_scenarios do |t|
      t.bigint :user_id, null: false
      t.string :name, limit: 100, null: false
      t.string :tool, limit: 30, null: false
      t.jsonb :inputs, null: false, default: {}
      t.bigint :fixed_asset_id
      t.bigint :bank_account_id
      t.timestamps
    end
    add_index :finance_financing_scenarios, [:user_id, :updated_at]
    add_foreign_key :finance_financing_scenarios, :users, on_delete: :cascade
    add_check_constraint :finance_financing_scenarios, "jsonb_typeof(inputs) = 'object'", name: "finance_financing_scenarios_inputs"

    add_column :finance_fixed_asset_liabilities, :allocation_percent, :decimal, precision: 7, scale: 4
    add_check_constraint :finance_fixed_asset_liabilities, "allocation_percent IS NULL OR allocation_percent > 0 AND allocation_percent <= 100", name: "finance_fixed_asset_liabilities_allocation"
    add_index :finance_fixed_asset_liabilities, [:user_id, :fixed_asset_id, :bank_account_id], unique: true, name: "index_finance_fixed_asset_liabilities_on_owner_asset_account"
    remove_index :finance_fixed_asset_liabilities, [:user_id, :bank_account_id], unique: true, name: "index_finance_fixed_asset_liabilities_on_owner_account"
    add_index :finance_fixed_asset_liabilities, [:user_id, :bank_account_id], name: "index_finance_fixed_asset_liabilities_on_owner_loan"

    add_column :finance_fixed_assets, :disposal_method, :string, limit: 20
    add_check_constraint :finance_fixed_assets, "disposal_method IS NULL OR disposal_method IN ('sale','trade_in','donation','retirement','write_off','other')", name: "finance_fixed_assets_disposal_method"
  end
end
