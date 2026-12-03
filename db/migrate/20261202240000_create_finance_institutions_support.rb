# Additive (docs/architecture/accounts-redesign.md). The GLOBAL institution registry stays in
# packages/finance-core/schema/institutions.json (read via app/services/finance/institution_domain.rb),
# the same pattern Fx::Registry already uses for currencies.json — no new global table, so a future
# bulk-import pipeline can replace the loader without a schema change. Only PERSONAL institutions
# (user-created, never published to the global list) need a table. finance_bank_accounts gets two
# nullable, mutually exclusive references: at most one of a global institution id or a personal
# institution row. Existing accounts keep both null and are unaffected (bank_name is unchanged).
class CreateFinanceInstitutionsSupport < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_user_institutions do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, default: -> { "gen_random_uuid()" }, null: false
      t.string :name, limit: 100, null: false
      t.string :country, limit: 2
      t.string :institution_type, limit: 30
      t.timestamps
    end
    add_index :finance_user_institutions, "user_id, lower((name)::text)", name: "index_finance_user_institutions_on_owner_name", unique: true
    add_index :finance_user_institutions, [:id, :user_id], unique: true, name: "index_finance_user_institutions_on_id_and_owner"
    add_index :finance_user_institutions, :uuid, unique: true

    add_column :finance_bank_accounts, :global_institution_id, :string, limit: 40
    add_column :finance_bank_accounts, :user_institution_id, :bigint
    add_index :finance_bank_accounts, :global_institution_id
    add_index :finance_bank_accounts, :user_institution_id
    add_check_constraint :finance_bank_accounts,
      "global_institution_id IS NULL OR user_institution_id IS NULL",
      name: "finance_bank_accounts_one_institution_reference"
  end
end
