class AddBudgetMethodInputs < ActiveRecord::Migration[8.1]
  def change
    add_column :finance_budgets, :method_inputs, :jsonb, null: false, default: {}
  end
end
