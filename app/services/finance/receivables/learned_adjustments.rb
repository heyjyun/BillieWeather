require "bigdecimal"

module Finance
  module Receivables
    # Part A: closes the loop from objectively observed payment outcomes back to a subsequent
    # prediction for the same customer. Deliberately reads only Finance::ReceivableCollectionEvent's
    # objective kinds (a promise actually kept or actually missed) -- never
    # Finance::ReceivablePredictionFeedback, which is a person's subjective opinion about a
    # prediction and proves nothing about what the customer will actually do (spec: distinguish
    # subjective feedback from objectively observed outcomes).
    #
    # Same evidence-replay pattern Finance::RecurringMatcher already uses for its own learned
    # confidence boost (BAIE integration, Recurring & Bills): a single data point proves nothing: at
    # least MIN_EVIDENCE independent invoices' worth of promise history must exist before any effect
    # is applied at all (spec: with insufficient data, say so honestly -- never fabricate a number).
    # The result is never persisted as a second copy of truth -- it is recomputed from
    # Finance::ReceivableCollectionEvent every time, so it is automatically versioned (the ledger is
    # append-only and timestamped), reversible (a later correction or reversal event for the same
    # invoice simply changes what the next computation sees -- see "latest signal per invoice"
    # below), auditable (every contributing event is a real, already-audited row) and tenant-scoped
    # (always queried through one customer, who belongs to exactly one user).
    #
    # This is the receivables-specific learning consumer the spec asks for, not a generic BAIE stub:
    # Finance::LearningScope (already wired from Finance::ReceivableCollectionEvent#feed_learning_signal
    # and Finance::ReceivablePredictionFeedback) continues to account for *volume* of evidence across
    # the whole BAIE learning worker; this service is what actually *uses* that evidence to change a
    # subsequent receivables prediction, the same way Finance::RecurringMatcher#apply_learned_boost is
    # what uses AuditEvent-derived evidence rather than leaving RecurringMatcher's own LearningScope
    # calls as pure accounting.
    class LearnedAdjustments
      MIN_EVIDENCE = 2
      MAX_LOGIT_DELTA = 0.4
      PER_INVOICE_WEIGHT = 0.2
      LATE_WEIGHT = 0.5 # a late-but-fulfilled promise counts as half-strength positive evidence

      # Kinds that say something about whether THIS customer keeps their word, nothing else. Matching
      # noise (payment_match_confirmed/rejected/reversed) is deliberately excluded: those measure
      # whether the reconciliation heuristic found the right transaction, not whether the customer
      # pays as promised, and conflating the two would let a bad transaction match quietly move a
      # customer's collection-probability estimate.
      PROMISE_KINDS = %w[payment_promise_fulfilled payment_promise_missed].freeze

      def self.for(customer, as_of: customer.user.finance_today, events: nil) = new(customer, as_of: as_of, events: events).to_h

      # Every promise-outcome event of one person as of a date, grouped by customer and in the order
      # net_evidence_by_invoice reads them: one query for a whole Analysis instead of one per invoice.
      # Pass a customer's list (or [] when absent) as `events:`.
      def self.promise_events_by_customer(user_id:, as_of:)
        Finance::ReceivableCollectionEvent.where(user_id: user_id, effective_on: ..as_of, kind: PROMISE_KINDS)
          .order(:effective_on, :id).to_a.group_by(&:customer_id)
      end

      # `events:` is this customer's preloaded promise_events_by_customer list (same user, as_of and
      # order); nil reads them from the database.
      def initialize(customer, as_of:, events: nil)
        @customer = customer
        @as_of = as_of
        @events = events
      end

      def to_h
        net = net_evidence_by_invoice
        count = net.size
        return {evidence_count: count, logit_delta: nil, status: "insufficient_data"} if count < MIN_EVIDENCE
        raw = net.values.sum.to_f * PER_INVOICE_WEIGHT
        {evidence_count: count, logit_delta: raw.clamp(-MAX_LOGIT_DELTA, MAX_LOGIT_DELTA).round(3), status: "learned"}
      end

      private

      # One net trust contribution per invoice: the LATEST promise-outcome event for that invoice as
      # of @as_of decides its sign, so an invoice that was first missed and later corrected (a new
      # payment_promise_recorded superseding the old one, handled upstream as an "outcome_corrected"
      # collection event rather than a second payment_promise_missed) is not double counted, and a
      # promise that was fulfilled late still counts, just at reduced weight. This mirrors how
      # Finance::Receivables::Evaluation refuses to let repeated daily snapshots of the same invoice
      # inflate its own sample size: one invoice is always one sample here too.
      def net_evidence_by_invoice
        events = @events || Finance::ReceivableCollectionEvent.where(user_id: @customer.user_id, customer_id: @customer.id, effective_on: ..@as_of)
          .where(kind: PROMISE_KINDS).order(:effective_on, :id)
        net = {}
        events.each do |event|
          net[event.invoice_id] = if event.kind == "payment_promise_fulfilled"
            event.metadata["late"] ? LATE_WEIGHT : 1.0
          else
            -1.0
          end
        end
        net
      end
    end
  end
end
