# Receivables Intelligence 2.0: "Payment promised" is a real status the Collection Assistant and the
# Invoice Intelligence drawer both need to show and filter on, so it lives on the invoice itself
# (like collection_hold_until/hold_reason already do for disputes) rather than only as a collection
# event. The full history of promises made/kept/missed still goes through
# finance_receivable_collection_events; these columns hold only the current, not-yet-resolved one.
class AddPaymentPromiseToFinanceReceivableInvoices < ActiveRecord::Migration[8.1]
  def change
    add_column :finance_receivable_invoices, :promised_payment_on, :date
    add_column :finance_receivable_invoices, :promised_payment_amount, :decimal, precision: 15, scale: 2
    add_column :finance_receivable_invoices, :promise_recorded_on, :date

    add_check_constraint :finance_receivable_invoices,
      "(promised_payment_on IS NULL) = (promise_recorded_on IS NULL)",
      name: "finance_receivable_invoices_promise_presence"
    add_check_constraint :finance_receivable_invoices,
      "promised_payment_amount IS NULL OR (promised_payment_amount > 0 AND promised_payment_amount <= amount)",
      name: "finance_receivable_invoices_promise_amount"
  end
end
