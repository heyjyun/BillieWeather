module Finance
  module Receivables
    # Persists today's prediction for a person's open invoices, at most once per invoice per day.
    # Reads the same Analysis/Features/Scorer that renders the live page, so a stored snapshot and the
    # view that triggered it always agree — this never recomputes anything differently from Analysis.
    #
    # Deliberately NOT wired into Analysis#build itself: Analysis is also used to replay the past
    # (Backtest, historical `as_of`), and a replay must never write a snapshot dated in the past that
    # was not actually generated and shown that day. Only call this for `as_of` equal to the person's
    # actual current date — the invoice-show path and the daily sweep rake task both do that.
    class Snapshotter
      def self.sweep!(user, as_of: user.finance_today)
        new(user: user, as_of: as_of).call
      end

      def initialize(user:, as_of:)
        @user = user
        @as_of = as_of
      end

      # One snapshot per open invoice for @as_of (existing ones are returned, not regenerated).
      def call
        analysis.scored_rows.select { |row| row[:open] }.map { |row| snapshot_for_row(row) }
      end

      def snapshot_for(invoice)
        row = analysis.scored_rows.find { |candidate| candidate[:invoice].id == invoice.id }
        return nil unless row && row[:open]
        snapshot_for_row(row)
      end

      private

      def analysis = @analysis ||= Analysis.new(user: @user, as_of: @as_of)

      def snapshot_for_row(row)
        invoice = row[:invoice]
        invoice.prediction_snapshots.find_by(generated_on: @as_of) || create_snapshot(invoice, row)
      end

      def create_snapshot(invoice, row)
        score = row[:score]
        outstanding = invoice.outstanding(@as_of)
        collection_amount = (outstanding * BigDecimal(score.eventual_probability.to_s)).round(2) if score&.scored
        features = row[:json][:features]
        ReceivablePredictionSnapshot.create!(
          user: @user, invoice: invoice, customer_id: invoice.customer_id,
          generated_at: Time.current, generated_on: @as_of,
          outstanding_amount: outstanding, currency: invoice.currency, due_on: invoice.due_on,
          features_version: features&.dig(:version) || Features::VERSION, features: features&.dig(:values) || {},
          scorer_version: score&.scored ? Scorers::DEFAULT : "aging_only",
          probability_30: score&.probability(30), probability_60: score&.probability(60), probability_90: score&.probability(90),
          expected_payment_on: (@as_of + score.expected_days if score&.scored),
          expected_collection_amount: collection_amount,
          estimated_loss_amount: (outstanding - collection_amount if collection_amount),
          risk_level: row[:json][:risk_level], risk_basis: score&.risk_basis || "aging_only",
          confidence: score&.confidence || "insufficient_data", calibrated: score&.calibrated || false,
          evidence: {contributions: score&.contributions || []}
        )
      rescue ActiveRecord::RecordNotUnique
        invoice.prediction_snapshots.find_by!(generated_on: @as_of)
      end
    end
  end
end
