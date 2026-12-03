require "bigdecimal"

module Finance
  module Receivables
    # Evaluates mature prediction snapshots against what actually happened (spec §11). Only ever
    # reads Finance::ReceivablePredictionSnapshot rows and the actual payments/write-offs recorded
    # since each snapshot's own generated_on — never a live recomputed prediction, and never a
    # snapshot that has not yet reached its horizon (no future information leaks into the result).
    #
    # Ground truth for "collected within N days" is relative to the snapshot's own frozen
    # outstanding_amount, not the invoice's current (possibly corrected) amount: payments received
    # strictly after generated_on, through generated_on + horizon, compared against what was owed at
    # prediction time. This stays correct even if the invoice amount is corrected afterward.
    #
    # Known limitation: this computes metrics on demand, like the existing Backtest; it does not yet
    # persist a history of past evaluation runs (spec's "preserve historical evaluation results").
    # That is a reasonable next increment once there is enough real evaluation volume to make a
    # persisted run history worth the added table.
    class Evaluation
      HORIZONS = [30, 60, 90].freeze
      MIN_SAMPLE = 10

      def self.for(user, as_of: user.finance_today) = new(user, as_of: as_of).to_h

      def initialize(user, as_of:)
        @user = user
        @as_of = as_of
      end

      def to_h
        generated = Finance::ReceivablePredictionSnapshot.for_user(@user).count
        scored = Finance::ReceivablePredictionSnapshot.for_user(@user).where.not(probability_30: nil).count
        {
          as_of: @as_of.iso8601,
          model_version: Scorers::DEFAULT,
          generated_predictions: generated,
          scored_predictions: scored,
          prediction_coverage: generated.positive? ? (scored.to_f / generated).round(4) : nil,
          by_horizon: HORIZONS.to_h { |horizon| [horizon, horizon_metrics(horizon)] },
          payment_date_error: payment_date_error
        }
      end

      private

      def probability_column(horizon) = :"probability_#{horizon}"

      def horizon_metrics(horizon)
        column = probability_column(horizon)
        snapshots = Finance::ReceivablePredictionSnapshot.for_user(@user)
          .where("generated_on <= ?", @as_of - horizon).where.not(column => nil)
          .includes(invoice: :payments).to_a
        return {sample_size: snapshots.size, status: "insufficient_data"} if snapshots.size < MIN_SAMPLE

        predicted = snapshots.map { |snapshot| snapshot[column].to_f }
        actual = snapshots.map { |snapshot| collected_within?(snapshot, horizon) ? 1.0 : 0.0 }
        brier = predicted.each_with_index.sum { |p, i| (p - actual[i])**2 } / predicted.size

        estimated_loss = snapshots.sum(BigDecimal(0)) { |snapshot| snapshot.outstanding_amount * (1 - snapshot[column].to_d) }
        realized_loss = snapshots.sum(BigDecimal(0)) { |snapshot| write_off_within(snapshot, horizon) }
        {
          sample_size: snapshots.size, status: "ok",
          brier_score: brier.round(4),
          predicted_collection_rate: (predicted.sum / predicted.size).round(4),
          observed_collection_rate: (actual.sum / actual.size).round(4),
          expected_collection_amount: money(snapshots.sum(BigDecimal(0)) { |snapshot| snapshot.outstanding_amount * snapshot[column].to_d }),
          actual_collection_amount: money(snapshots.sum(BigDecimal(0)) { |snapshot| collected_amount_within(snapshot, horizon) }),
          estimated_loss: money(estimated_loss), realized_loss: money(realized_loss),
          realized_loss_note: "Counts only invoices actually written off within the horizon, never invoices merely unpaid so far."
        }
      end

      # Payments received strictly after the snapshot, through its horizon date, measured against
      # what was owed when the snapshot was taken.
      def paid_since(snapshot, horizon)
        horizon_date = snapshot.generated_on + horizon
        snapshot.invoice.payments.select { |payment| payment.received_on > snapshot.generated_on && payment.received_on <= horizon_date }
          .sum(BigDecimal(0)) { |payment| payment.amount.to_d }
      end

      def collected_within?(snapshot, horizon) = paid_since(snapshot, horizon) >= snapshot.outstanding_amount

      def collected_amount_within(snapshot, horizon) = [paid_since(snapshot, horizon), snapshot.outstanding_amount].min

      def write_off_within(snapshot, horizon)
        invoice = snapshot.invoice
        return BigDecimal(0) unless invoice.written_off? && invoice.written_off_on && invoice.written_off_on <= snapshot.generated_on + horizon
        invoice.written_off_amount.to_d
      end

      # Mean absolute error, in days, between a scored snapshot's expected payment date and the date
      # the invoice's outstanding balance (as of the snapshot) was actually fully paid off. Right-
      # censored: only snapshots old enough that the outcome has had time to resolve, and only where
      # full repayment actually happened (a still-open or written-off invoice has no "actual date").
      def payment_date_error
        snapshots = Finance::ReceivablePredictionSnapshot.for_user(@user).where.not(expected_payment_on: nil)
          .where("generated_on <= ?", @as_of - HORIZONS.max).includes(invoice: :payments).to_a
        errors = snapshots.filter_map do |snapshot|
          actual = actual_settlement_date(snapshot)
          (actual - snapshot.expected_payment_on).to_i.abs if actual
        end
        return {sample_size: errors.size, status: "insufficient_data"} if errors.size < MIN_SAMPLE
        {sample_size: errors.size, status: "ok", mean_absolute_error_days: (errors.sum.to_f / errors.size).round(2)}
      end

      def actual_settlement_date(snapshot)
        total = BigDecimal(0)
        snapshot.invoice.payments.select { |payment| payment.received_on > snapshot.generated_on }.each do |payment|
          total += payment.amount.to_d
          return payment.received_on if total >= snapshot.outstanding_amount
        end
        nil
      end

      def money(value)
        whole, fraction = BigDecimal(value.to_s).round(2).to_s("F").split(".")
        "#{whole}.#{fraction.to_s.ljust(2, "0")}"
      end
    end
  end
end
