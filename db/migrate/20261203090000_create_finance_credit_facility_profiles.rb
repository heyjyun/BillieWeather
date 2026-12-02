# Structured credit lines (docs/architecture/nl-intelligence-engine.md §Persistence). Additive only.
#
# A credit line is one financial account (finance_bank_accounts, the ONLY liability) with:
#   - a profile: whether several cards share it, the last observed available credit (with its date), whether the
#     amount owed is known, and whether instalment plans exist. Unknown stays unknown: nothing defaults to 0;
#   - one row per card (finance_payment_instruments) with the card's currency and how that currency settles into the
#     line (e.g. a USD card partly settled in CNY). The card's currency position is the account's currency subledger
#     (finance_account_currency_ledgers), so a card is never a second liability.
class CreateFinanceCreditFacilityProfiles < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_credit_facility_profiles do |t|
      t.bigint :user_id, null: false
      t.bigint :bank_account_id, null: false
      t.boolean :shared, null: false, default: false
      t.decimal :available_credit, precision: 15, scale: 2
      t.date :available_credit_on
      t.string :outstanding_status, null: false, default: "unknown"
      t.string :installment_status, null: false, default: "unknown"
      t.string :source, null: false, default: "manual"
      t.timestamps
      t.index :bank_account_id, unique: true, name: "index_finance_credit_facility_profiles_one_per_account"
      t.index [:id, :user_id], unique: true, name: "index_finance_credit_facility_profiles_on_id_and_owner"
      t.check_constraint "available_credit IS NULL OR available_credit >= 0", name: "finance_credit_facility_available"
      t.check_constraint "(available_credit IS NULL) = (available_credit_on IS NULL)", name: "finance_credit_facility_available_dated"
      t.check_constraint "outstanding_status IN ('unknown','known')", name: "finance_credit_facility_outstanding"
      t.check_constraint "installment_status IN ('unknown','present','none')", name: "finance_credit_facility_installments"
      t.check_constraint "source IN ('text','screenshot','ai','manual','statement')", name: "finance_credit_facility_source"
    end
    add_foreign_key :finance_credit_facility_profiles, :users, on_delete: :cascade
    add_foreign_key :finance_credit_facility_profiles, :finance_bank_accounts, column: [:bank_account_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :cascade, name: "fk_finance_credit_facility_profiles_account_owner"

    create_table :finance_credit_facility_instruments do |t|
      t.bigint :user_id, null: false
      t.bigint :credit_facility_profile_id, null: false
      t.bigint :payment_instrument_id, null: false
      t.string :currency_code, limit: 3, null: false
      t.string :settles_into_currency, limit: 3
      t.string :settlement_mode
      t.timestamps
      t.index :payment_instrument_id, unique: true, name: "index_finance_credit_facility_instruments_one_per_card"
      t.index :credit_facility_profile_id, name: "index_finance_credit_facility_instruments_on_profile"
      t.check_constraint "currency_code ~ '^[A-Z]{3}$'", name: "finance_credit_facility_instruments_currency"
      t.check_constraint "settles_into_currency IS NULL OR (settles_into_currency ~ '^[A-Z]{3}$' AND settles_into_currency <> currency_code)",
        name: "finance_credit_facility_instruments_settles_into"
      t.check_constraint "(settles_into_currency IS NULL) = (settlement_mode IS NULL)", name: "finance_credit_facility_instruments_mode_presence"
      t.check_constraint "settlement_mode IS NULL OR settlement_mode IN ('full','partial')", name: "finance_credit_facility_instruments_mode"
    end
    add_foreign_key :finance_credit_facility_instruments, :users, on_delete: :cascade
    add_foreign_key :finance_credit_facility_instruments, :finance_credit_facility_profiles, column: [:credit_facility_profile_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :cascade, name: "fk_finance_credit_facility_instruments_profile_owner"
    add_foreign_key :finance_credit_facility_instruments, :finance_payment_instruments, column: [:payment_instrument_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :cascade, name: "fk_finance_credit_facility_instruments_card_owner"
  end
end
