# Unified multi-currency financial architecture (docs/architecture/multi-currency-ledger.md).
#
# Purely additive. Existing rows keep their meaning through the column defaults:
#   bank_posting_status = posted, settlement_status = not_required
# so every current balance, report and total reads exactly what it read before. Deterministic backfill of
# currency subledgers and recorded originals is a separate, idempotent task: `bin/rails finance:multi_currency:backfill`.
class UnifiedMultiCurrencyLedger < ActiveRecord::Migration[8.1]
  def change
    # ---- Payment instruments: cards and wallets that draw on one financial account -----------------------------
    create_table :finance_payment_instruments do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :bank_account_id, null: false
      t.string :instrument_type, null: false, default: "physical_card"
      t.string :label, limit: 60
      t.string :last4, limit: 4
      t.string :identity_key
      t.datetime :archived_at
      t.timestamps
      t.index :uuid, unique: true
      t.index [:id, :user_id], unique: true, name: "index_finance_payment_instruments_on_id_and_owner"
      t.index [:user_id, :identity_key], unique: true, where: "identity_key IS NOT NULL", name: "index_finance_payment_instruments_identity"
      t.index :bank_account_id
      t.check_constraint "instrument_type IN ('physical_card','virtual_card','digital_wallet','other')", name: "finance_payment_instruments_type"
      t.check_constraint "last4 IS NULL OR last4 ~ '^[0-9]{4}$'", name: "finance_payment_instruments_last4"
      t.check_constraint "identity_key IS NULL OR identity_key ~ '^[0-9a-f]{64}$'", name: "finance_payment_instruments_identity_key"
    end
    add_foreign_key :finance_payment_instruments, :users
    add_foreign_key :finance_payment_instruments, :finance_bank_accounts, column: [:bank_account_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :cascade, name: "fk_finance_payment_instruments_account_owner"

    # ---- Account currency subledgers: one native-currency position per (account, currency) -------------------
    create_table :finance_account_currency_ledgers do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :bank_account_id, null: false
      t.string :currency_code, limit: 3, null: false
      t.string :status, null: false, default: "active"
      # Why the subledger exists: the account's primary currency, a confirmed posting in this currency,
      # a dated balance observation, or an explicit user statement. Never a foreign-currency purchase alone.
      t.string :origin, null: false
      t.bigint :ledger_account_id
      t.timestamps
      t.index :uuid, unique: true
      t.index [:id, :user_id], unique: true, name: "index_finance_currency_ledgers_on_id_and_owner"
      t.index [:bank_account_id, :currency_code], unique: true, name: "index_finance_currency_ledgers_one_per_currency"
      t.check_constraint "status IN ('active','closed')", name: "finance_currency_ledgers_status"
      t.check_constraint "origin IN ('primary','posting','observation','user')", name: "finance_currency_ledgers_origin"
      t.check_constraint "currency_code ~ '^[A-Z]{3}$'", name: "finance_currency_ledgers_code"
    end
    add_foreign_key :finance_account_currency_ledgers, :users
    add_foreign_key :finance_account_currency_ledgers, :finance_bank_accounts, column: [:bank_account_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :cascade, name: "fk_finance_currency_ledgers_account_owner"

    # ---- Transactions: original economic facts and independent lifecycle dimensions -------------------------
    # `amount` + denomination (source_currency → statement → account) stays the amount as recorded and is never
    # rewritten by a settlement. `original_*` is the economic original when separately known (NULL = unknown).
    add_column :finance_transactions, :original_amount, :decimal, precision: 28, scale: 4
    add_column :finance_transactions, :original_currency, :string, limit: 3
    add_column :finance_transactions, :bank_posting_status, :string, null: false, default: "posted"
    add_column :finance_transactions, :settlement_status, :string, null: false, default: "not_required"
    add_column :finance_transactions, :reconciliation_status, :string, null: false, default: "unreconciled"
    # Display cache of confirmed allocations when they share one currency (rebuildable; never authoritative).
    add_column :finance_transactions, :settled_amount, :decimal, precision: 28, scale: 4
    add_column :finance_transactions, :settled_currency, :string, limit: 3
    add_column :finance_transactions, :settled_on, :date
    # A bank statement row that became the settlement evidence of an existing entry: kept, not live.
    add_column :finance_transactions, :settled_into_id, :bigint
    add_column :finance_transactions, :payment_instrument_id, :bigint
    add_column :finance_transactions, :reverses_transaction_id, :bigint
    add_index :finance_transactions, :settled_into_id, where: "settled_into_id IS NOT NULL"
    add_index :finance_transactions, :payment_instrument_id, where: "payment_instrument_id IS NOT NULL"
    add_index :finance_transactions, :reverses_transaction_id, unique: true, where: "reverses_transaction_id IS NOT NULL",
      name: "index_finance_transactions_one_reversal"
    add_index :finance_transactions, [:user_id, :bank_posting_status], where: "bank_posting_status <> 'posted'",
      name: "index_finance_transactions_not_posted"
    add_check_constraint :finance_transactions, "bank_posting_status IN ('pending','posted','cancelled','reversed')",
      name: "finance_transactions_bank_posting_status"
    add_check_constraint :finance_transactions, "settlement_status IN ('not_required','unsettled','partially_settled','settled')",
      name: "finance_transactions_settlement_status"
    add_check_constraint :finance_transactions, "reconciliation_status IN ('unreconciled','suggested','reconciled')",
      name: "finance_transactions_reconciliation_status"
    add_check_constraint :finance_transactions, "original_amount IS NULL OR original_currency IS NOT NULL",
      name: "finance_transactions_original_denominated"
    add_check_constraint :finance_transactions, "(settled_amount IS NULL) = (settled_currency IS NULL)",
      name: "finance_transactions_settled_denominated"
    add_check_constraint :finance_transactions, "settled_into_id IS NULL OR settled_into_id <> id",
      name: "finance_transactions_settled_into_other"
    add_check_constraint :finance_transactions, "reverses_transaction_id IS NULL OR reverses_transaction_id <> id",
      name: "finance_transactions_reverses_other"
    add_foreign_key :finance_transactions, :finance_transactions, column: [:settled_into_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :nullify, name: "fk_finance_transactions_settled_into_owner"
    add_foreign_key :finance_transactions, :finance_transactions, column: [:reverses_transaction_id, :user_id],
      primary_key: [:id, :user_id], name: "fk_finance_transactions_reverses_owner"
    add_foreign_key :finance_transactions, :finance_payment_instruments, column: [:payment_instrument_id, :user_id],
      primary_key: [:id, :user_id], name: "fk_finance_transactions_instrument_owner"

    # ---- Settlements: what the financial institution actually posted -------------------------------------------
    create_table :finance_settlements do |t|
      t.bigint :user_id, null: false
      t.uuid :uuid, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :bank_account_id, null: false
      t.bigint :account_currency_ledger_id, null: false
      t.decimal :settled_amount, precision: 28, scale: 4, null: false # ledger-signed, settlement currency
      t.string :settled_currency, limit: 3, null: false
      t.date :settlement_date, null: false
      # Settlement-currency units per one original-currency unit. Independent of market rates.
      t.decimal :effective_fx_rate, precision: 30, scale: 12
      t.string :rate_from_currency, limit: 3
      t.string :rate_source, null: false, default: "none" # disclosed | derived | none
      t.decimal :fee_amount, precision: 28, scale: 4 # separately identified by the institution, settlement currency
      t.string :status, null: false, default: "confirmed"
      t.bigint :reverses_settlement_id
      t.string :bank_reference, limit: 120
      t.bigint :source_statement_id
      t.bigint :source_transaction_id
      t.string :source_document_reference, limit: 200
      t.string :decided_by, null: false, default: "user"
      t.string :fingerprint, limit: 64, null: false
      t.timestamps
      t.index :uuid, unique: true
      t.index [:id, :user_id], unique: true, name: "index_finance_settlements_on_id_and_owner"
      t.index [:user_id, :fingerprint], unique: true, name: "index_finance_settlements_fingerprint"
      t.index :bank_account_id
      t.index :account_currency_ledger_id
      t.index :source_transaction_id, unique: true, where: "source_transaction_id IS NOT NULL AND status = 'confirmed'",
        name: "index_finance_settlements_one_per_source_row"
      t.index :reverses_settlement_id, unique: true, where: "reverses_settlement_id IS NOT NULL"
      t.check_constraint "status IN ('confirmed','reversed')", name: "finance_settlements_status"
      t.check_constraint "rate_source IN ('disclosed','derived','none')", name: "finance_settlements_rate_source"
      t.check_constraint "(rate_source = 'none') = (effective_fx_rate IS NULL)", name: "finance_settlements_rate_presence"
      t.check_constraint "effective_fx_rate IS NULL OR (effective_fx_rate > 0 AND rate_from_currency IS NOT NULL)", name: "finance_settlements_rate_value"
      t.check_constraint "settled_amount <> 0", name: "finance_settlements_nonzero"
      t.check_constraint "fee_amount IS NULL OR fee_amount >= 0", name: "finance_settlements_fee"
      t.check_constraint "decided_by IN ('user','rule','auto','import')", name: "finance_settlements_decided_by"
      t.check_constraint "reverses_settlement_id IS NULL OR reverses_settlement_id <> id", name: "finance_settlements_reverses_other"
    end
    add_foreign_key :finance_settlements, :users
    add_foreign_key :finance_settlements, :finance_bank_accounts, column: [:bank_account_id, :user_id],
      primary_key: [:id, :user_id], name: "fk_finance_settlements_account_owner"
    add_foreign_key :finance_settlements, :finance_account_currency_ledgers, column: [:account_currency_ledger_id, :user_id],
      primary_key: [:id, :user_id], name: "fk_finance_settlements_currency_ledger_owner"
    add_foreign_key :finance_settlements, :finance_transactions, column: [:source_transaction_id, :user_id],
      primary_key: [:id, :user_id], name: "fk_finance_settlements_source_row_owner"
    add_foreign_key :finance_settlements, :finance_settlements, column: [:reverses_settlement_id, :user_id],
      primary_key: [:id, :user_id], name: "fk_finance_settlements_reverses_owner"
    add_foreign_key :finance_settlements, :finance_statements, column: :source_statement_id, on_delete: :nullify

    # ---- Settlement allocations: many transactions ↔ many settlements ----------------------------------------
    create_table :finance_settlement_allocations do |t|
      t.bigint :user_id, null: false
      t.bigint :settlement_id, null: false
      t.bigint :transaction_id, null: false
      t.decimal :settled_amount, precision: 28, scale: 4, null: false # portion of the settlement, its currency
      t.decimal :original_amount, precision: 28, scale: 4 # portion of the original it settles, NULL = unknown
      t.timestamps
      t.index [:settlement_id, :transaction_id], unique: true, name: "index_finance_settlement_allocations_pair"
      t.index :transaction_id
      t.check_constraint "settled_amount <> 0", name: "finance_settlement_allocations_nonzero"
    end
    add_foreign_key :finance_settlement_allocations, :users
    add_foreign_key :finance_settlement_allocations, :finance_settlements, column: [:settlement_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :cascade, name: "fk_finance_settlement_allocations_settlement_owner"
    add_foreign_key :finance_settlement_allocations, :finance_transactions, column: [:transaction_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :cascade, name: "fk_finance_settlement_allocations_transaction_owner"

    # ---- Presentation preference: per viewer, never a property of the account ---------------------------------
    create_table :finance_account_display_preferences do |t|
      t.references :user, null: false, foreign_key: true
      # Plain key: a future Business account can be viewed by members other than its owner.
      t.references :bank_account, null: false, foreign_key: {to_table: :finance_bank_accounts, on_delete: :cascade}
      t.string :currency_display_mode, null: false, default: "single"
      t.timestamps
      t.index [:user_id, :bank_account_id], unique: true, name: "index_finance_account_display_prefs_unique"
      t.check_constraint "currency_display_mode IN ('single','multi')", name: "finance_account_display_mode"
    end

    # ---- Double-entry accounting foundation (shared by Personal and Business books) -------------------------
    create_table :finance_ledger_accounts do |t|
      t.bigint :user_id, null: false
      t.references :book, null: false, foreign_key: {to_table: :finance_books}
      t.uuid :uuid, null: false, default: -> { "gen_random_uuid()" }
      t.string :code, limit: 20, null: false
      t.string :name, limit: 120, null: false
      t.string :account_class, null: false
      t.string :system_key, limit: 80
      t.bigint :bank_account_id
      t.string :currency, limit: 3 # native currency for monetary ledger accounts; NULL for functional-only accounts
      t.bigint :parent_id
      t.datetime :archived_at
      t.timestamps
      t.index :uuid, unique: true
      t.index [:id, :user_id], unique: true, name: "index_finance_ledger_accounts_on_id_and_owner"
      t.index [:book_id, :code], unique: true
      t.index [:book_id, :system_key], unique: true, where: "system_key IS NOT NULL"
      t.check_constraint "account_class IN ('asset','liability','equity','income','expense')", name: "finance_ledger_accounts_class"
    end
    add_foreign_key :finance_ledger_accounts, :users
    add_foreign_key :finance_ledger_accounts, :finance_bank_accounts, column: [:bank_account_id, :user_id],
      primary_key: [:id, :user_id], name: "fk_finance_ledger_accounts_bank_account_owner"
    add_foreign_key :finance_ledger_accounts, :finance_ledger_accounts, column: :parent_id
    add_foreign_key :finance_account_currency_ledgers, :finance_ledger_accounts, column: [:ledger_account_id, :user_id],
      primary_key: [:id, :user_id], name: "fk_finance_currency_ledgers_ledger_account_owner"

    create_table :finance_journal_entries do |t|
      t.bigint :user_id, null: false
      t.references :book, null: false, foreign_key: {to_table: :finance_books}
      t.uuid :uuid, null: false, default: -> { "gen_random_uuid()" }
      t.string :functional_currency, limit: 3, null: false
      t.date :recognition_date, null: false
      t.date :posting_date, null: false
      t.string :entry_type, null: false
      t.string :status, null: false, default: "posted"
      t.string :source_type, limit: 60
      t.bigint :source_id
      t.string :source_key, limit: 120, null: false # idempotency: one posting per source fact and version
      t.bigint :reverses_entry_id
      t.string :memo, limit: 300
      t.string :created_by, null: false, default: "system"
      t.datetime :created_at, null: false
      t.index :uuid, unique: true
      t.index [:id, :user_id], unique: true, name: "index_finance_journal_entries_on_id_and_owner"
      t.index [:book_id, :source_key], unique: true
      t.index [:source_type, :source_id]
      t.index :reverses_entry_id, unique: true, where: "reverses_entry_id IS NOT NULL"
      t.check_constraint "status IN ('posted','reversed')", name: "finance_journal_entries_status"
      t.check_constraint "entry_type IN ('transaction','settlement','repayment','transfer','accrual','receipt','revaluation','adjustment','reversal','opening')",
        name: "finance_journal_entries_type"
      t.check_constraint "reverses_entry_id IS NULL OR reverses_entry_id <> id", name: "finance_journal_entries_reverses_other"
    end
    add_foreign_key :finance_journal_entries, :users
    add_foreign_key :finance_journal_entries, :finance_journal_entries, column: [:reverses_entry_id, :user_id],
      primary_key: [:id, :user_id], name: "fk_finance_journal_entries_reverses_owner"

    create_table :finance_journal_lines do |t|
      t.bigint :user_id, null: false
      t.bigint :journal_entry_id, null: false
      t.bigint :ledger_account_id, null: false
      t.bigint :account_currency_ledger_id
      t.decimal :functional_amount, precision: 28, scale: 4, null: false # debit positive, credit negative
      t.decimal :native_amount, precision: 28, scale: 4, null: false
      t.string :native_currency, limit: 3, null: false
      t.decimal :accounting_exchange_rate, precision: 30, scale: 12 # functional per native unit; NULL when same currency
      t.string :exchange_rate_reference, limit: 160 # settlement uuid, snapshot id, or carrying-value basis
      t.string :memo, limit: 200
      t.datetime :created_at, null: false
      t.index :journal_entry_id
      t.index :ledger_account_id
      t.check_constraint "functional_amount <> 0 OR native_amount <> 0", name: "finance_journal_lines_nonzero"
      t.check_constraint "accounting_exchange_rate IS NULL OR accounting_exchange_rate > 0", name: "finance_journal_lines_rate"
    end
    add_foreign_key :finance_journal_lines, :users
    add_foreign_key :finance_journal_lines, :finance_journal_entries, column: [:journal_entry_id, :user_id],
      primary_key: [:id, :user_id], on_delete: :cascade, name: "fk_finance_journal_lines_entry_owner"
    add_foreign_key :finance_journal_lines, :finance_ledger_accounts, column: [:ledger_account_id, :user_id],
      primary_key: [:id, :user_id], name: "fk_finance_journal_lines_ledger_account_owner"
    add_foreign_key :finance_journal_lines, :finance_account_currency_ledgers, column: [:account_currency_ledger_id, :user_id],
      primary_key: [:id, :user_id], name: "fk_finance_journal_lines_currency_ledger_owner"
  end
end
