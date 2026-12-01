# Demo Data Studio (docs/architecture/demo-data-studio.md): an internal, web-only tool for one account.
#
# demo_studio_operators: the ownership proof for that account, bound to the immutable users.finance_owner_uid
# after the account clicked a signed link sent to its address. Access needs the exact address AND this row.
#
# demo_studio_workspaces: one synthetic dataset each. Its records live under a separate synthetic user
# (workspace_user_id, an address on the reserved .invalid domain), never under the operator or anyone else.
# owner_user_id is nullified (not cascaded) when the operator account is deleted, so orphaned synthetic
# users stay findable and are removed by DemoStudio::Workspaces.cleanup_orphans!.
class CreateDemoStudioTables < ActiveRecord::Migration[8.1]
  def change
    create_table :demo_studio_operators do |t|
      t.integer :user_id, null: false
      t.uuid :finance_owner_uid, null: false
      t.string :verified_email, null: false, limit: 254
      t.datetime :verified_at, null: false
      t.timestamps
    end
    add_index :demo_studio_operators, :user_id, unique: true
    add_index :demo_studio_operators, :finance_owner_uid, unique: true
    add_foreign_key :demo_studio_operators, :users, on_delete: :cascade

    create_table :demo_studio_workspaces do |t|
      t.integer :owner_user_id
      t.uuid :owner_finance_uid, null: false
      t.integer :workspace_user_id
      t.string :name, null: false, limit: 60
      t.string :profile_key, null: false, limit: 40
      t.bigint :seed, null: false
      t.integer :months, null: false
      t.string :base_currency, null: false, limit: 3
      t.jsonb :currencies, null: false, default: []
      t.date :as_of
      t.string :status, null: false, default: "pending", limit: 20
      t.boolean :active, null: false, default: false
      t.jsonb :summary, null: false, default: {}
      t.jsonb :ground_truth, null: false, default: {}
      t.jsonb :evaluation, null: false, default: {}
      t.jsonb :consistency, null: false, default: {}
      t.text :error
      t.datetime :generated_at
      t.datetime :evaluated_at
      t.timestamps
    end
    add_index :demo_studio_workspaces, :owner_user_id
    add_index :demo_studio_workspaces, :owner_finance_uid
    add_index :demo_studio_workspaces, :workspace_user_id, unique: true
    add_foreign_key :demo_studio_workspaces, :users, column: :owner_user_id, on_delete: :nullify
    add_foreign_key :demo_studio_workspaces, :users, column: :workspace_user_id, on_delete: :nullify
    add_check_constraint :demo_studio_workspaces, "status IN ('pending', 'generating', 'ready', 'failed')", name: "demo_studio_workspaces_status"
    add_check_constraint :demo_studio_workspaces, "months BETWEEN 1 AND 24", name: "demo_studio_workspaces_months"
    add_check_constraint :demo_studio_workspaces, "jsonb_typeof(currencies) = 'array'", name: "demo_studio_workspaces_currencies"
  end
end
