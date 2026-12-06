require "bigdecimal"

module Finance
  module Receivables
    # A continuously updated payment profile for one customer (spec §9: Customer Intelligence).
    # Built only from the person's own recorded invoices, payments and collection events — nothing
    # here is imputed. Wraps Receivables::History (the same settled-invoice statistics Analysis
    # already scores invoices with) rather than recomputing them differently.
    #
    # `observations` returns structured {key:, params:} entries, not English sentences — the view
    # layer renders them through I18n, like every other user-facing string in this app.
    class CustomerProfile
      RECENT_WINDOW_DAYS = 180
      DETERIORATION_THRESHOLD_DAYS = 7

      def self.for(customer, as_of: customer.user.finance_today, **preloaded) = new(customer, as_of: as_of, **preloaded).to_h

      # Analysis builds a profile for every customer; it passes what it already loaded so a profile
      # costs no queries of its own: `user`, `invoices` (ALL of this customer's invoices with payments,
      # not only those issued by as_of), `currency`, a shared `converter` for that currency, and
      # `promise_events` (LearnedAdjustments.promise_events_by_customer). Omitted values are read here.
      def initialize(customer, as_of:, user: nil, invoices: nil, currency: nil, converter: nil, promise_events: nil)
        @customer = customer
        @user = user || customer.user
        @as_of = as_of
        @invoices = invoices || customer.invoices.includes(:payments).to_a
        @history = History.new(@invoices, as_of: @as_of)
        @currency = currency || Fx::Preferences.new(@user).read[:base_currency].to_s.presence || "USD"
        @converter = converter || Currency.new(to: @currency)
        @promise_events = promise_events
      end

      def to_h
        {
          customer_id: @customer.id, as_of: @as_of.iso8601,
          invoice_count: @invoices.size,
          currency: @currency,
          total_invoiced: money(convert_sum { |invoice| invoice.amount.to_d }),
          total_collected: money(convert_sum { |invoice| invoice.paid_amount(@as_of) }),
          outstanding_balance: money(convert_sum { |invoice| invoice.outstanding(@as_of) }),
          missing_valuations: missing_valuation_count,
          on_time_payment_rate: @history.on_time_ratio,
          average_days_late: @history.average_days_late,
          median_days_late: median_days_late,
          partial_payment_rate: partial_payment_rate,
          promise_fulfillment_rate: promise_fulfillment_rate,
          write_off_rate: write_off_rate,
          data_sufficiency: @history.sufficient? ? "sufficient" : "insufficient_data",
          confidence: confidence,
          recent_behavior: recent_behavior,
          observations: observations
        }
      end

      private

      # Audit fix (item 8): a customer's invoices can be in more than one currency (nothing in
      # Finance::ReceivableInvoice ties a customer to a single currency); summing their amounts raw
      # used to silently treat, say, 100 EUR and 100 USD as the same 200. Every total is converted to
      # the person's own base currency first; an invoice whose currency has no known rate as of
      # @as_of is excluded from the sum and counted in `missing_valuations`, never dropped silently
      # or treated as zero.
      def convert_sum
        @invoices.sum(BigDecimal(0)) { |invoice| @converter.convert(yield(invoice), from: invoice.currency, on: @as_of) || BigDecimal(0) }
      end

      # Counted once per invoice (not once per total computed from it): three totals share the same
      # set of invoices, so an invoice whose currency has no known rate must be reported as one
      # missing valuation, not three.
      def missing_valuation_count
        @invoices.count { |invoice| @converter.convert(invoice.amount.to_d, from: invoice.currency, on: @as_of).nil? }
      end

      def confidence
        return "insufficient_data" unless @history.sufficient?
        (@history.settled_count >= 6) ? "medium" : "low"
      end

      def settled_invoices
        @settled_invoices ||= @invoices.filter_map { |invoice| [invoice, Receivables.settled_on(invoice, @as_of)].freeze if Receivables.settled_on(invoice, @as_of) }
      end

      def days_late_for(settled)
        settled.map { |invoice, on| [(on - invoice.due_on).to_i, 0].max }
      end

      def median_days_late
        return nil unless @history.sufficient?
        delays = days_late_for(settled_invoices).sort
        return nil if delays.empty?
        mid = delays.size / 2
        delays.size.odd? ? delays[mid].to_f : (delays[mid - 1] + delays[mid]) / 2.0
      end

      def partial_payment_rate
        return nil unless @history.sufficient?
        multi = settled_invoices.count { |invoice, on| invoice.payments.count { |payment| payment.received_on <= on } > 1 }
        (multi.to_f / settled_invoices.size).round(4)
      end

      def write_off_rate
        return nil if @invoices.empty?
        written_off = @invoices.count { |invoice| invoice.written_off? && invoice.written_off_on <= @as_of }
        (written_off.to_f / @invoices.size).round(4)
      end

      # Subjective agreement/disagreement with a prediction is never used here — only objectively
      # observed promise outcomes (Finance::ReceivableCollectionEvent kinds, never NEUTRAL_KINDS).
      def promise_fulfillment_rate
        if @promise_events
          return nil if @promise_events.empty?
          return (@promise_events.count { |event| event.kind == "payment_promise_fulfilled" }.to_f / @promise_events.size).round(4)
        end
        events = Finance::ReceivableCollectionEvent.where(user: @user, customer: @customer, effective_on: ..@as_of)
          .where(kind: %w[payment_promise_fulfilled payment_promise_missed])
        return nil if events.empty?
        (events.where(kind: "payment_promise_fulfilled").count.to_f / events.count).round(4)
      end

      # Compares the customer's own recent settled invoices against their own lifetime average, so a
      # habitually late payer is not flagged just for being habitually late — only an actual shift
      # away from their own established pattern counts (spec §9: distinguish habitual lateness from
      # a new deterioration).
      def recent_behavior
        return "insufficient_data" unless @history.sufficient?
        recent = settled_invoices.select { |_invoice, on| on >= @as_of - RECENT_WINDOW_DAYS }
        return "insufficient_data" if recent.size < 2
        recent_avg = days_late_for(recent).sum.to_f / recent.size
        lifetime_avg = @history.average_days_late.to_f
        if recent_avg > lifetime_avg + DETERIORATION_THRESHOLD_DAYS
          "deteriorating"
        elsif recent_avg < lifetime_avg - DETERIORATION_THRESHOLD_DAYS
          "improving"
        else
          "stable"
        end
      end

      def observations
        list = []
        if @history.sufficient?
          avg = @history.average_days_late.to_f
          list << {key: "typical_delay", params: {low: [avg - 5, 0].max.round, high: (avg + 5).round}}
        end
        list << {key: "deteriorating_behavior"} if recent_behavior == "deteriorating"
        list << {key: "improving_behavior"} if recent_behavior == "improving"
        list
      end

      def money(value)
        whole, fraction = BigDecimal(value.to_s).round(2).to_s("F").split(".")
        "#{whole}.#{fraction.to_s.ljust(2, "0")}"
      end
    end
  end
end
