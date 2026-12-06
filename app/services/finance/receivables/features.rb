module Finance
  module Receivables
    # Versioned feature vector for one open invoice as of a date. Scorers (Scorers::Baseline today, a
    # trained model later) read only this vector, so a future model can be trained and backtested on
    # exactly the same inputs. Bump VERSION whenever a feature's meaning changes.
    module Features
      VERSION = "receivables-features-v1"
      BUCKETS = %w[current 1_30 31_60 61_90 90_plus].freeze

      Vector = Data.define(:version, :values) do
        def [](key) = values.fetch(key)

        def to_h = {version: version, values: values}
      end

      module_function

      def bucket_for(days_overdue)
        case days_overdue
        when ..0 then "current"
        when 1..30 then "1_30"
        when 31..60 then "31_60"
        when 61..90 then "61_90"
        else "90_plus"
        end
      end

      # invoice: an open ReceivableInvoice; history: the customer's Receivables::History as of `as_of`.
      def extract(invoice, history:, as_of:, learned: nil)
        outstanding = invoice.outstanding(as_of)
        amount = invoice.amount.to_d
        paid = invoice.paid_amount(as_of)
        days_overdue = [(as_of - invoice.due_on).to_i, 0].max
        typical = history.typical_amount
        hold = invoice.collection_hold_until.present? && invoice.collection_hold_until >= as_of
        # Part A: this customer's own validated promise-keeping history (Receivables::LearnedAdjustments),
        # never the invoice's own prediction feedback -- a customer's reliability is about what they
        # actually did on OTHER invoices, not an opinion about this one. nil (not 0) below the evidence
        # threshold, so Scorers::Baseline can tell "no learned evidence yet" from "learned evidence of
        # exactly zero effect" and never silently apply a fabricated adjustment.
        learned ||= Receivables::LearnedAdjustments.for(invoice.customer, as_of: as_of)
        Vector.new(version: VERSION, values: {
          amount: amount.to_f,
          outstanding: outstanding.to_f,
          outstanding_ratio: amount.positive? ? (outstanding / amount).to_f.round(4) : 0.0,
          partially_paid: paid.positive?,
          days_overdue: days_overdue,
          days_until_due: [(invoice.due_on - as_of).to_i, 0].max,
          aging_bucket: bucket_for(days_overdue),
          on_hold: hold,
          hold_days_remaining: hold ? (invoice.collection_hold_until - as_of).to_i : 0,
          history_sufficient: history.sufficient?,
          history_settled_count: history.settled_count,
          history_on_time_ratio: history.on_time_ratio,
          history_average_days_late: history.average_days_late,
          history_write_off_count: history.write_off_count,
          amount_to_typical_ratio: (typical&.positive? ? (amount / typical).to_f.round(4) : nil),
          learned_promise_reliability_evidence_count: learned[:evidence_count],
          learned_promise_reliability_logit_delta: learned[:logit_delta]
        })
      end
    end
  end
end
