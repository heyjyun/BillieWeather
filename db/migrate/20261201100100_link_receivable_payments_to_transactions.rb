class LinkReceivablePaymentsToTransactions < ActiveRecord::Migration[8.1]
  def change
    add_reference :finance_receivable_payments, :ledger_transaction,
      index: {unique: true}, foreign_key: {to_table: :finance_transactions, on_delete: :nullify}
  end
end
