require "bigdecimal"

module ClientApi
  module V1
    # Outcome-recording endpoints for Receivables Risk invoices, for the apps: record a payment,
    # write off a balance, record/miss a payment promise, place/release a collection hold. The same
    # operations the website already exposes (Finance::ReceivablesController), kept here so the
    # closed-loop outcome data (Receivables Intelligence 2.0) is not web-only.
    class ReceivableInvoicesController < BaseController
      before_action { head :not_found unless Finance::Receivables.enabled? }
      before_action :authenticate_client!
      before_action :load_invoice
      rate_limit to: 30, within: 1.minute, by: -> { current_user.id }, with: -> { head :too_many_requests }
      rescue_from ActiveRecord::RecordNotFound, with: -> { head :not_found }
      rescue_from Finance::ReceivableInvoice::InvalidOperation do |error|
        render json: {error: error.message}, status: :unprocessable_entity
      end

      # `client_request_id` (optional; 8 to 64 characters of A-Z a-z 0-9 . _ : -, generated once per user action)
      # makes a retry safe (PWA-156): the same id returns the same payment_id and the invoice as it stands, with
      # the response header `Idempotent-Replayed: true`, and records nothing. The same id with another amount,
      # date or ledger transaction is 422 `client_request_id_reused`. Without an id every request is a new payment.
      def payment
        payment = @invoice.record_payment!(amount: params[:amount], received_on: params[:received_on].presence || current_user.finance_today,
          note: params[:note], ledger_transaction_id: params[:ledger_transaction_id].presence, client_request_id: params[:client_request_id].presence)
        response.set_header("Idempotent-Replayed", "true") if payment.replayed?
        render json: {invoice: invoice_json, payment_id: payment.id}
      rescue ActiveRecord::RecordNotUnique, ActiveRecord::InvalidForeignKey, ActiveRecord::RecordInvalid
        render json: {error: "invalid_transaction"}, status: :unprocessable_entity
      end

      def write_off
        @invoice.write_off!(on: params[:on].presence || current_user.finance_today, reason: params[:reason])
        render json: {invoice: invoice_json}
      end

      def promise
        @invoice.record_payment_promise!(on: params[:on], amount: params[:amount].presence, note: params[:note])
        render json: {invoice: invoice_json}
      end

      def promise_missed
        @invoice.payment_promise_missed!
        render json: {invoice: invoice_json}
      end

      def hold
        @invoice.place_on_hold!(reason: params[:reason], until_date: params[:until])
        render json: {invoice: invoice_json}
      end

      def release_hold
        @invoice.release_hold!
        render json: {invoice: invoice_json}
      end

      private

      def load_invoice
        @invoice = Finance::ReceivableInvoice.for_user(current_user).find(params[:id])
      end

      def invoice_json
        {id: @invoice.id, status: @invoice.status, outstanding_amount: money(@invoice.outstanding),
         promised_payment_on: @invoice.promised_payment_on&.iso8601, promised_payment_amount: (money(@invoice.promised_payment_amount) if @invoice.promised_payment_amount),
         collection_hold_until: @invoice.collection_hold_until&.iso8601, hold_reason: @invoice.hold_reason}
      end

      def money(value)
        whole, fraction = BigDecimal(value.to_s).round(2).to_s("F").split(".")
        "#{whole}.#{fraction.to_s.ljust(2, "0")}"
      end
    end
  end
end
