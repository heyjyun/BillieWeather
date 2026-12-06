require "bigdecimal"

module Finance
  module Receivables
    # Read-only seam for Cash-flow Forecast (spec §14; contract agreed with the Cash Flow Forecast 2.0
    # workstream in .git/billie-coordination/DEMO_MASTER.md). Receivables Intelligence never edits a
    # Forecast file or table directly — Forecast calls this and decides how to fold it in.
    #
    # Only invoices the scorer actually expects to collect (eventual_probability >= 0.5) are included,
    # each dated at the scorer's expected payment day and weighted by that probability, so Forecast is
    # adding a probability-weighted expectation, not a face-value schedule (that already exists
    # separately as Analysis's `risk_adjusted_forecast`/scheduled series for the Scenario Analysis
    # tab). Money is decimal, like every other amount in this app — never cents.
    class ExpectedCollectionsProvider
      HORIZON_DAYS = 90
      MIN_PROBABILITY = 0.5

      # `analysis:` lets a caller that also shows the Analysis (the forecast page) share one build of
      # it; it is used only when it is for the same as_of, otherwise a fresh one is built here.
      def self.call(user:, as_of: user.finance_today, horizon_days: HORIZON_DAYS, analysis: nil)
        new(user: user, as_of: as_of, horizon_days: horizon_days, analysis: analysis).call
      end

      def self.total_by_date(user:, as_of: user.finance_today, horizon_days: HORIZON_DAYS)
        call(user: user, as_of: as_of, horizon_days: horizon_days).each_with_object(Hash.new(BigDecimal(0))) do |entry, totals|
          totals[entry[:expected_on]] += entry[:expected_amount]
        end
      end

      def initialize(user:, as_of:, horizon_days:, analysis: nil)
        @user = user
        @as_of = as_of
        @horizon_days = horizon_days
        @analysis = analysis if analysis && analysis.as_of == as_of
      end

      def call
        open_rows = analysis.scored_rows.select { |row| row[:open] }
        return [] if open_rows.empty?
        # Today's prediction snapshot per invoice in one query (unique per invoice and day), not one
        # find_by per expected collection.
        @snapshot_ids = ReceivablePredictionSnapshot.where(invoice_id: open_rows.map { |row| row[:invoice].id }, generated_on: @as_of)
          .pluck(:invoice_id, :id).to_h
        @customer_ids = open_rows.map { |row| row[:invoice].customer_id }.uniq
        open_rows.filter_map { |row| entry_for(row) }
      end

      private

      def analysis = @analysis ||= Analysis.new(user: @user, as_of: @as_of)

      def entry_for(row)
        score = row[:score]
        return nil unless score&.scored && score.eventual_probability >= MIN_PROBABILITY
        expected_on = @as_of + score.expected_days
        return nil if expected_on > @as_of + @horizon_days
        invoice = row[:invoice]
        outstanding = invoice.outstanding(@as_of)
        {
          invoice_id: invoice.id, customer_id: invoice.customer_id,
          expected_on: expected_on, expected_amount: (outstanding * BigDecimal(score.eventual_probability.to_s)).round(2),
          currency: invoice.currency, confidence: score.confidence, source: "receivables_prediction_snapshot",
          prediction_snapshot_id: @snapshot_ids[invoice.id],
          already_counted_as_recurring_income: recurring_rule_for(invoice.customer_id).present?,
          matched_recurring_rule_id: recurring_rule_for(invoice.customer_id)
        }
      end

      # Strong (not fuzzy) evidence only: this customer's own past payments were themselves posted
      # through a recurring rule (Finance::Transaction#recurring_rule_id), so Forecast's recurring
      # projection already accounts for this money and must not double-count it here.
      #
      # The newest such payment's rule for every customer with an open invoice, from one query (it was
      # one query per customer); a customer without one maps to nil.
      def recurring_rule_for(customer_id)
        @recurring_rules ||= Finance::ReceivablePayment.joins(:invoice, :ledger_transaction)
          .where(user: @user, finance_receivable_invoices: {customer_id: @customer_ids})
          .where.not(finance_transactions: {recurring_rule_id: nil})
          .select("DISTINCT ON (finance_receivable_invoices.customer_id) finance_receivable_invoices.customer_id AS rule_customer_id, finance_transactions.recurring_rule_id AS rule_id")
          .order("finance_receivable_invoices.customer_id", received_on: :desc, id: :desc)
          .to_h { |row| [row.rule_customer_id, row.rule_id] }
        @recurring_rules[customer_id]
      end
    end
  end
end
