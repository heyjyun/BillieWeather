class CreateFinanceLoanServicingProfiles < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_loan_servicing_profiles do |t|
      t.bigint :user_id, null: false
      t.bigint :bank_account_id, null: false, index: {unique: true}
      t.string :day_count, null: false
      t.decimal :fees, precision: 15, scale: 2
      t.decimal :escrow, precision: 15, scale: 2
      t.integer :version, null: false
    end
    add_foreign_key :finance_loan_servicing_profiles, :finance_bank_accounts,
      column: [:bank_account_id, :user_id], primary_key: [:id, :user_id], on_delete: :cascade

    create_table :finance_loan_rate_periods do |t|
      t.references :profile, null: false, foreign_key: {to_table: :finance_loan_servicing_profiles, on_delete: :cascade}
      t.date :effective_on
      t.decimal :annual_rate, null: false
      t.string :source
      t.string :note
    end
    add_index :finance_loan_rate_periods, [:profile_id, :effective_on], unique: true
    add_index :finance_loan_rate_periods, :profile_id, unique: true, where: "effective_on IS NULL", name: "one_undated_rate_per_loan_profile"
    add_check_constraint :finance_loan_rate_periods, "annual_rate >= 0 AND annual_rate < 100", name: "loan_rate_period_valid_rate"
  end
end
