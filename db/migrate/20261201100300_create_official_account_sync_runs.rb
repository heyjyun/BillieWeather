class CreateOfficialAccountSyncRuns < ActiveRecord::Migration[8.1]
  def change
    create_table :official_account_sync_runs, id: :uuid do |t|
      t.string :source, :destination, :account_email, :mode, :status, null: false
      t.bigint :actor_id, :account_id, null: false
      t.bigint :rollback_actor_id
      t.string :before_digest, :after_digest
      t.jsonb :summary, null: false, default: {}
      t.text :sealed_data
      t.datetime :applied_at, :rolled_back_at
      t.timestamps
      t.index [:account_id, :created_at]
    end
  end
end
