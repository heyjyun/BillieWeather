# Receivables Risk Analysis (docs/architecture/receivables-risk.md): customers, invoices and the
# payments received against them.
#
# Purely additive: three new owner-scoped tables, nothing existing changes. `change` is reversible
# (rolling back removes only these three tables). Every reference carries the owner (composite
# foreign keys on [id, user_id], invariant I-7), so an invoice can never point at another person's
# customer and a payment can never point at another person's invoice. Rows go with the user
# (ON DELETE CASCADE on user_id) and with "Delete my financial data" (Finance::DataDeletion).
class CreateFinanceReceivables < ActiveRecord::Migration[8.1]
  MONEY_LIMIT = "10000000000000"

  def change
    create_table :finance_receivable_customers do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, null: false, default: -> { "gen_random_uuid()" }
      t.string :name, limit: 120, null: false
      t.text :note
      t.datetime :archived_at
      t.timestamps
    end
    add_foreign_key :finance_receivable_customers, :users, on_delete: :cascade
    add_index :finance_receivable_customers, :uuid, unique: true
    add_index :finance_receivable_customers, [:id, :user_id], unique: true, name: "index_finance_receivable_customers_on_id_and_owner"
    add_index :finance_receivable_customers, "user_id, lower((name)::text)", unique: true, name: "index_finance_receivable_customers_on_owner_and_lower_name"

    create_table :finance_receivable_invoices do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :customer_id, null: false
      t.string :number, limit: 60
      t.string :currency, limit: 3, null: false
      t.decimal :amount, precision: 15, scale: 2, null: false
      t.date :issued_on, null: false
      t.date :due_on, null: false
      # open | paid | written_off. "paid" is derived from the payments and kept here for queries.
      t.string :status, null: false, default: "open"
      t.date :paid_on
      # Temporary non-collection: the person expects the money later (dispute, agreed payment plan).
      t.date :collection_hold_until
      t.string :hold_reason, limit: 20
      # Actual bad debt: only an explicit write-off by the person.
      t.date :written_off_on
      t.decimal :written_off_amount, precision: 15, scale: 2
      t.string :write_off_reason, limit: 200
      t.text :note
      t.timestamps
    end
    add_foreign_key :finance_receivable_invoices, :users, on_delete: :cascade
    add_foreign_key :finance_receivable_invoices, :finance_receivable_customers, column: [:customer_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_receivable_invoices_customer_id_owner"
    add_index :finance_receivable_invoices, :uuid, unique: true
    add_index :finance_receivable_invoices, [:id, :user_id], unique: true, name: "index_finance_receivable_invoices_on_id_and_owner"
    add_index :finance_receivable_invoices, [:user_id, :status, :due_on], name: "index_finance_receivable_invoices_on_owner_status_due"
    add_index :finance_receivable_invoices, [:customer_id, :user_id], name: "index_finance_receivable_invoices_on_customer_and_owner"
    add_check_constraint :finance_receivable_invoices, "status IN ('open', 'paid', 'written_off')", name: "finance_receivable_invoices_status"
    add_check_constraint :finance_receivable_invoices, "amount > 0 AND amount < #{MONEY_LIMIT}", name: "finance_receivable_invoices_amount"
    add_check_constraint :finance_receivable_invoices, "currency ~ '^[A-Z]{3}$'", name: "finance_receivable_invoices_currency"
    add_check_constraint :finance_receivable_invoices, "due_on >= issued_on", name: "finance_receivable_invoices_dates"
    add_check_constraint :finance_receivable_invoices, "hold_reason IS NULL OR hold_reason IN ('dispute', 'payment_plan', 'other')", name: "finance_receivable_invoices_hold_reason"
    add_check_constraint :finance_receivable_invoices, "(status = 'written_off') = (written_off_on IS NOT NULL) AND (written_off_on IS NULL) = (written_off_amount IS NULL)",
      name: "finance_receivable_invoices_write_off"
    add_check_constraint :finance_receivable_invoices, "written_off_amount IS NULL OR (written_off_amount > 0 AND written_off_amount <= amount)",
      name: "finance_receivable_invoices_write_off_amount"
    add_check_constraint :finance_receivable_invoices, "(status = 'paid') = (paid_on IS NOT NULL)", name: "finance_receivable_invoices_paid_on"

    create_table :finance_receivable_payments do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :invoice_id, null: false
      t.decimal :amount, precision: 15, scale: 2, null: false
      t.date :received_on, null: false
      t.string :note, limit: 200
      t.timestamps
    end
    add_foreign_key :finance_receivable_payments, :users, on_delete: :cascade
    add_foreign_key :finance_receivable_payments, :finance_receivable_invoices, column: [:invoice_id, :user_id], primary_key: [:id, :user_id],
      on_delete: :cascade, name: "fk_finance_receivable_payments_invoice_id_owner"
    add_index :finance_receivable_payments, :uuid, unique: true
    add_index :finance_receivable_payments, [:invoice_id, :user_id, :received_on], name: "index_finance_receivable_payments_on_invoice_owner_date"
    add_index :finance_receivable_payments, [:user_id, :received_on], name: "index_finance_receivable_payments_on_owner_date"
    add_check_constraint :finance_receivable_payments, "amount > 0 AND amount < #{MONEY_LIMIT}", name: "finance_receivable_payments_amount"
  end
end
