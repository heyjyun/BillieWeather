module Finance
  module Receivables
    module Scorers
      # baseline-heuristic-v1: a transparent, hand-set additive score on the log-odds scale. It is NOT
      # trained or calibrated on outcomes; every probability it gives is an uncalibrated estimate and
      # the weights below are documented assumptions, not measured effects.
      #
      # Eventual collection:  p = sigmoid(BASE + sum(contributions))
      # Timing:               P(collected within h days) = p * F(h), where F is a logistic curve in
      #                       days centred on the expected collection delay and rescaled so F(0) = 0.
      #
      # It abstains (no probabilities, no date) unless the customer has at least
      # History::MIN_SETTLED settled invoices; the invoice then gets an aging-only risk level.
      class Baseline
        NAME = "baseline-heuristic-v1"
        BASE = 2.2
        BUCKET_WEIGHTS = {"current" => 0.0, "1_30" => -0.3, "31_60" => -0.8, "61_90" => -1.3, "90_plus" => -2.0}.freeze
        DAYS_OVERDUE_WEIGHT = -0.01
        ON_TIME_WEIGHT = 2.0
        DAYS_LATE_WEIGHT = -0.03
        SETTLED_WEIGHT = 0.1
        WRITE_OFF_WEIGHT = -0.8
        AMOUNT_WEIGHT = -0.5
        PARTIAL_WEIGHT = 0.4
        # Aging-only risk level when history is insufficient (no probability is claimed).
        AGING_RISK = {"current" => "low", "1_30" => "medium", "31_60" => "high", "61_90" => "high", "90_plus" => "high"}.freeze

        def name = NAME

        def calibrated? = false

        def score(features)
          v = features.values
          contributions = aging_contributions(v)
          unless v[:history_sufficient]
            # Without enough history no weight is applied: the factors are listed for context only.
            contributions.each { |item| item[:effect] = nil }
            contributions << {factor: "payment_history", value: v[:history_settled_count], effect: nil, status: "insufficient_data"}
            contributions << {factor: "partial_payment", value: v[:partially_paid], effect: nil} if v[:partially_paid]
            return Score.new(scored: false, eventual_probability: nil, expected_days: nil, risk_level: AGING_RISK.fetch(v[:aging_bucket]),
              risk_basis: "aging_only", confidence: "insufficient_data", calibrated: false, contributions: contributions, probability_within: ->(_days) {})
          end

          contributions << {factor: "on_time_ratio", value: v[:history_on_time_ratio], effect: ON_TIME_WEIGHT * (v[:history_on_time_ratio] - 0.5)}
          contributions << {factor: "average_days_late", value: v[:history_average_days_late], effect: DAYS_LATE_WEIGHT * [v[:history_average_days_late], 60].min}
          contributions << {factor: "paid_invoice_count", value: v[:history_settled_count], effect: SETTLED_WEIGHT * [v[:history_settled_count], 10].min}
          contributions << {factor: "write_off_history", value: v[:history_write_off_count], effect: WRITE_OFF_WEIGHT * [v[:history_write_off_count], 3].min} if v[:history_write_off_count].positive?
          ratio = v[:amount_to_typical_ratio]
          if ratio
            effect = (ratio > 1) ? AMOUNT_WEIGHT * [Math.log2(ratio), 3].min : 0.0
            contributions << {factor: "amount_vs_typical", value: ratio, effect: effect}
          end
          contributions << {factor: "partial_payment", value: true, effect: PARTIAL_WEIGHT} if v[:partially_paid]
          contributions << {factor: "collection_hold", value: v[:hold_days_remaining], effect: 0.0} if v[:on_hold]
          # Part A: Finance::Receivables::LearnedAdjustments, this customer's own validated
          # promise-keeping history. nil below its own evidence threshold -- listed for context with
          # no effect applied, exactly like "payment_history" above when a customer has no settled
          # invoices at all, rather than silently treating "not enough evidence yet" as "no effect."
          if v[:learned_promise_reliability_logit_delta]
            contributions << {factor: "learned_promise_reliability", value: v[:learned_promise_reliability_evidence_count],
              effect: v[:learned_promise_reliability_logit_delta]}
          else
            contributions << {factor: "learned_promise_reliability", value: v[:learned_promise_reliability_evidence_count], effect: nil, status: "insufficient_data"}
          end

          logit = BASE + contributions.sum { |item| item[:effect].to_f }
          eventual = 1.0 / (1.0 + Math.exp(-logit))
          delay = expected_delay(v)
          curve = timing_curve(delay)
          within = ->(days) { (eventual * curve.call(days)).round(4) }
          p90 = within.call(90)
          level = if p90 >= 0.75
            "low"
          elsif p90 >= 0.45
            "medium"
          else
            "high"
          end
          contributions.each { |item| item[:effect] = item[:effect].round(3) if item[:effect] }
          Score.new(scored: true, eventual_probability: eventual.round(4), expected_days: delay.round, risk_level: level, risk_basis: "model",
            confidence: confidence(v[:history_settled_count]), calibrated: false, contributions: contributions, probability_within: within)
        end

        private

        def aging_contributions(v)
          [{factor: "aging_bucket", value: v[:aging_bucket], effect: BUCKET_WEIGHTS.fetch(v[:aging_bucket])},
            {factor: "days_overdue", value: v[:days_overdue], effect: DAYS_OVERDUE_WEIGHT * [v[:days_overdue], 365].min}]
        end

        # Days from as_of until the expected payment: due date plus the customer's average lateness;
        # once that point has passed, a delay that grows with how overdue the invoice already is.
        # A collection hold pushes it past the hold date.
        def expected_delay(v)
          delay = v[:days_until_due] - v[:days_overdue] + v[:history_average_days_late].to_f
          delay = [7 + 0.25 * v[:days_overdue], 120].min if delay < 3
          delay = [delay, v[:hold_days_remaining] + 1].max if v[:on_hold]
          delay.to_f
        end

        def timing_curve(delay)
          spread = 7 + 0.1 * delay
          raw = ->(days) { 1.0 / (1.0 + Math.exp(-(days - delay) / spread)) }
          start = raw.call(0)
          ->(days) { [(raw.call(days) - start) / (1 - start), 0.0].max }
        end

        # Never "high": the model is uncalibrated, so more history only moves low -> medium.
        def confidence(settled) = (settled >= 6) ? "medium" : "low"
      end
    end
  end
end
