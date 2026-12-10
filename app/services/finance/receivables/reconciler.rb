require "bigdecimal"

module Finance
  module Receivables
    # Generates reconciliation candidates pairing an incoming ledger transaction with an outstanding
    # invoice. Automation only ever suggests — Finance::ReceivableMatchCandidate#confirm!/#reject!/
    # #defer! is how a person resolves one. This service only creates the suggestion queue; it never
    # links a payment itself.
    #
    # Conservative on purpose: a candidate is only generated when the currency matches and the
    # transaction's amount exactly equals either the invoice's remaining balance or its original
    # amount. Unlike Finance::RecurringMatcher (which estimates around a "usual" recurring amount),
    # there is no tolerance band for a one-off invoice — an inexact amount is not evidence. Customer
    # name, invoice reference and date proximity only refine the (internal-only, never shown as a raw
    # number) ranking score, they never gate candidate creation on their own.
    #
    # Known limitation: Finance::ReceivablePayment allows only one Finance::ReceivablePayment per
    # ledger transaction (existing uniqueness constraint, kept so Cash-flow Forecast's double-counting
    # exclusion stays a simple lookup). Splitting one transaction's amount across several invoices is
    # not supported yet; "N transactions -> one invoice" and "one transaction -> one invoice" are.
    class Reconciler
      WINDOW_DAYS = 120
      AMOUNT_TOLERANCE = BigDecimal("0.01")
      DATE_PROXIMITY_DAYS = 45

      def self.sweep!(user) = new(user).call

      def initialize(user)
        @user = user
      end

      # Candidates created or already present (never re-scores or revives a rejected pair).
      def call
        candidate_transactions.flat_map { |transaction| candidates_for(transaction) }
      end

      private

      def candidate_transactions
        matched_ids = Finance::ReceivablePayment.where(user: @user).where.not(ledger_transaction_id: nil).select(:ledger_transaction_id)
        Finance::Transaction.included.income_kind.where(user: @user, booked_on: (@user.finance_today - WINDOW_DAYS)..).where.not(id: matched_ids)
      end

      def open_invoices
        @open_invoices ||= Finance::ReceivableInvoice.for_user(@user).where(status: "open").includes(:customer).to_a
      end

      def candidates_for(transaction)
        open_invoices.filter_map { |invoice| candidate_for(transaction, invoice) }
      end

      def candidate_for(transaction, invoice)
        return nil unless transaction.denominated_currency == invoice.currency
        matches_outstanding = amounts_equal?(transaction.amount, invoice.outstanding)
        matches_full = amounts_equal?(transaction.amount, invoice.amount)
        return nil unless matches_outstanding || matches_full
        name_hit = name_match?(transaction, invoice.customer)
        reference_hit = reference_match?(transaction, invoice)
        proximate = (transaction.booked_on - invoice.due_on).to_i.abs <= DATE_PROXIMITY_DAYS
        score = [0.4 + (matches_outstanding ? 0.1 : 0) + (name_hit ? 0.3 : 0) + (reference_hit ? 0.15 : 0) + (proximate ? 0.05 : 0), 1.0].min
        evidence = {
          amount_match: matches_outstanding ? "outstanding_balance" : "full_invoice_amount",
          customer_name_match: name_hit, invoice_reference_match: reference_hit,
          transaction_date: transaction.booked_on.iso8601, invoice_due_date: invoice.due_on.iso8601
        }
        persist_candidate(transaction, invoice, score, evidence)
      end

      def amounts_equal?(a, b) = (BigDecimal(a.to_s) - BigDecimal(b.to_s)).abs <= AMOUNT_TOLERANCE

      def name_match?(transaction, customer)
        text = [transaction.description, transaction.original_description].compact.join(" ").downcase
        customer.name.downcase.split(/\s+/).reject { |token| token.length < 3 }.any? { |token| text.include?(token) }
      end

      def reference_match?(transaction, invoice)
        return false if invoice.number.blank?
        [transaction.description, transaction.original_description].compact.any? { |text| text.include?(invoice.number) }
      end

      def persist_candidate(transaction, invoice, score, evidence)
        Finance::ReceivableMatchCandidate.find_or_create_by!(user: @user, ledger_transaction: transaction, invoice: invoice) do |candidate|
          candidate.score = score
          candidate.evidence = evidence
        end.tap do |candidate|
          if candidate.previously_new_record?
            Finance::ReceivableCollectionEvent.record!(invoice, "payment_match_suggested",
              metadata: {transaction_id: transaction.id, match_candidate_id: candidate.id}, source: "system",
              idempotency_key: "match_suggested:#{candidate.id}")
          end
        end
      rescue ActiveRecord::RecordNotUnique
        Finance::ReceivableMatchCandidate.find_by!(user: @user, transaction_id: transaction.id, invoice_id: invoice.id)
      end
    end
  end
end
