# Connect (Financial Data Hub §8, docs/architecture/financial-data-hub-connect-api.md): the connection
# workspace's own tables. Purely additive, three new owner-scoped tables, nothing existing changes.
#
# - finance_institution_connections is one link between a person and an institution through a named
#   provider adapter (app/services/finance/connect/provider_adapter.rb). `institution_ref` matches the
#   id shape Finance::InstitutionSearch::Result already returns ("cmb", "user:42", ...), so the same
#   global + personal institution registry is reused rather than building a second one (§8.1). No real
#   provider is configured today (§8.3) -- access_token/refresh_token stay nil until one is, and are
#   encrypted the same way app/models/ai/connection.rb encrypts :secret so a database dump alone never
#   discloses a credential.
# - finance_connected_accounts is what a connection's own discover_accounts call found, one row per
#   external account. `bank_account_id` is an optional bridge to this app's existing manual ledger
#   accounts (Finance::BankAccount); nothing reconciles automatically today, a later milestone can.
# - finance_connection_events is the audit log (§8.4): every consent, connect, disconnect, reauthorize,
#   sync and error is written here, in the same transaction as the state change, by
#   Finance::InstitutionConnection's lifecycle methods -- never appended to ad hoc by a controller.
class CreateFinanceConnectTables < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_institution_connections do |t|
      t.bigint :user_id, null: false
      # The institution, as Finance::InstitutionSearch::Result#id already shapes it: a global registry
      # id (e.g. "cmb") or "user:<Finance::UserInstitution id>". Name/country/category are cached from
      # the registry at connect time so a connection's own history survives a later registry edit.
      t.string :institution_ref, limit: 160, null: false
      t.string :institution_name, limit: 160
      t.string :institution_country, limit: 2
      t.string :institution_category, limit: 40
      # Which Finance::Connect::ProviderAdapter subclass this connection speaks to (its #provider_key).
      # "mock" only ever appears in this app's own test runs (Finance::Connect::ProviderRegistry).
      t.string :provider_key, limit: 40, null: false
      t.string :status, limit: 16, null: false, default: "pending" # pending | connected | error | revoked
      t.string :external_item_id, limit: 160
      t.string :access_token
      t.string :refresh_token
      t.jsonb :consent_scope, null: false, default: {}
      t.datetime :consent_recorded_at
      t.datetime :last_synced_at
      t.string :health_status, limit: 16, null: false, default: "unknown" # unknown | healthy | degraded | error | revoked
      t.string :last_error, limit: 500
      t.timestamps
    end
    add_index :finance_institution_connections, [:id, :user_id], unique: true, name: "index_finance_institution_connections_on_id_and_owner"
    add_index :finance_institution_connections, [:user_id, :status]
    # One active (pending/connected) connection per institution per owner (§8.1): a second "Connect"
    # click on the same institution reuses or replaces it, it never silently doubles up.
    add_index :finance_institution_connections, [:user_id, :institution_ref], unique: true,
      where: "status IN ('pending','connected')", name: "index_finance_institution_connections_active_owner_institution"
    add_check_constraint :finance_institution_connections, "status IN ('pending','connected','error','revoked')",
      name: "finance_institution_connections_status"
    add_check_constraint :finance_institution_connections, "health_status IN ('unknown','healthy','degraded','error','revoked')",
      name: "finance_institution_connections_health_status"

    create_table :finance_connected_accounts do |t|
      t.bigint :institution_connection_id, null: false
      t.bigint :user_id, null: false # denormalized owner, so a security check never needs the join
      t.bigint :bank_account_id # optional bridge to the existing manual ledger account, never required
      t.string :external_account_id, limit: 160, null: false
      t.string :account_type, limit: 24 # checking | savings | credit_card | loan | investment | cash | payment_app | other
      t.string :currency, limit: 3
      t.string :display_name, limit: 160
      t.string :mask, limit: 8
      t.decimal :current_balance, precision: 20, scale: 4
      t.decimal :available_balance, precision: 20, scale: 4
      t.datetime :last_balance_synced_at
      t.timestamps
    end
    add_index :finance_connected_accounts, [:id, :user_id], unique: true, name: "index_finance_connected_accounts_on_id_and_owner"
    add_index :finance_connected_accounts, [:institution_connection_id, :external_account_id], unique: true,
      name: "index_finance_connected_accounts_connection_and_external_id"

    create_table :finance_connection_events do |t|
      t.bigint :institution_connection_id, null: false
      t.bigint :user_id, null: false # denormalized owner, so the audit log can be queried/secured without a join
      t.string :event_type, limit: 24, null: false # initiate | consent | connect | disconnect | reauthorize | sync_transactions | sync_balances | revoke | error | callback
      t.string :actor, limit: 16, null: false # user | system | provider | mock
      t.datetime :occurred_at, null: false
      t.jsonb :metadata, null: false, default: {}
      t.datetime :created_at, null: false
    end
    add_index :finance_connection_events, [:institution_connection_id, :occurred_at]
    add_index :finance_connection_events, [:user_id, :occurred_at]
    add_check_constraint :finance_connection_events, "pg_column_size(metadata) <= 16384", name: "finance_connection_events_metadata_size"
  end
end
