# Converted flow facts of the materialization engine (docs/campaigns/task-01/ARCHITECTURE.md §4a): per owner,
# reporting currency, account and month, the sum of the entries Fx::LedgerValues converts row by row, as that
# class computed them. Derived data only. A month's rows are valid while its row in
# finance_flow_valued_periods carries the stamp of the rate sheets that month can use.
class CreateFinanceFlowValuedFacts < ActiveRecord::Migration[8.1]
  def change
    create_table :finance_flow_valued_facts do |t|
      t.references :user, null: false, foreign_key: {on_delete: :cascade}, index: false
      t.string :target, null: false
      t.bigint :account_key, null: false
      t.date :period, null: false
      t.string :kind
      t.string :category
      t.boolean :excluded
      t.boolean :cancelled
      t.decimal :value_sum
      t.bigint :first_id
      t.bigint :missing_ids, array: true, null: false, default: []
      t.index [:user_id, :target, :period], name: "index_finance_flow_valued_facts_owner_period"
    end

    create_table :finance_flow_valued_periods do |t|
      t.references :user, null: false, foreign_key: {on_delete: :cascade}, index: false
      t.string :target, null: false
      t.date :period, null: false
      t.string :stamp, null: false
      t.datetime :created_at, null: false
      t.index [:user_id, :target, :period], unique: true, name: "index_finance_flow_valued_periods_key"
    end
  end
end
