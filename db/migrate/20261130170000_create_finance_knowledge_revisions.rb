class CreateFinanceKnowledgeRevisions < ActiveRecord::Migration[8.0]
  def change
    add_column :users, :finance_knowledge_version, :bigint, null: false, default: 0
    create_table :finance_knowledge_revisions do |t|
      t.references :user, null: false, foreign_key: {on_delete: :cascade}
      t.bigint :version, null: false
      t.integer :schema_version, null: false, default: 1
      t.string :match_key, null: false, limit: 80
      t.bigint :category_id
      t.string :state, null: false, limit: 12
      t.string :source, null: false, limit: 32
      t.bigint :evidence, array: true, null: false, default: []
      t.datetime :expires_at, null: false
      t.datetime :created_at, null: false
      t.index [:user_id, :version], unique: true
      t.index [:user_id, :match_key, :version], unique: true, name: "index_knowledge_key_revision"
      t.check_constraint "(category_id IS NOT NULL AND match_key ~ '^[a-z][a-z &''-]{2,78}[a-z]$') OR (category_id IS NULL AND match_key IN ('pattern/net_outflow','pattern/spending_growth'))", name: "finance_knowledge_capability"
      t.check_constraint "state IN ('candidate','validated','shadow','active','revoked','expired') AND cardinality(evidence) <= 3 AND version > 0", name: "finance_knowledge_revision_shape"
    end
  end
end
