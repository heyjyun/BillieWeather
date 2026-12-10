# PWA-156: a retried "record payment" request must not record a second payment.
#
# The caller sends an optional client_request_id, chosen once per user action. It is stored on the payment, and
# the partial unique index makes a second payment with the same id on the same invoice impossible, whatever the
# application code does (Finance::ReceivableInvoice#record_payment! returns the stored payment instead).
#
# Additive: one nullable column and one index. No backfill: existing payments keep NULL, which means "recorded
# without an idempotency key". The index covers only rows WHERE client_request_id IS NOT NULL, and every existing
# row is NULL, so it starts empty and cannot fail on existing data (no pre-check query is needed). The build
# takes a brief lock on a small table (one row per payment a person recorded).
#
# Rollback: `down` drops the index and the column. Keys already stored are lost, so a request retried across the
# rollback would be recorded twice again; nothing else depends on the column.
class AddClientRequestIdToFinanceReceivablePayments < ActiveRecord::Migration[8.1]
  def change
    add_column :finance_receivable_payments, :client_request_id, :string, limit: 64
    add_index :finance_receivable_payments, [:user_id, :invoice_id, :client_request_id], unique: true,
      where: "client_request_id IS NOT NULL", name: "index_finance_receivable_payments_on_client_request"
  end
end
