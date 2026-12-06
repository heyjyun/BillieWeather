module Finance
  module Financing
    # Splits one actual loan repayment into principal, interest, fees and escrow (pure, BigDecimal, no I/O).
    # This is the one allocation rule of the Financing Engine: RepaymentRecorder (the repayment form, "split an
    # existing payment", Billie and every recurring loan occurrence through LoanPayments) calls it; nothing else
    # splits a loan payment.
    #
    #   principal = payment - interest - fees - escrow      (never more than the owed balance)
    #
    # Interest, by `basis`:
    #   :stated         the person typed the interest (e.g. from the lender's statement) -> used as is
    #   :schedule       computed from the loan terms with the loan's day-count convention (DAY_COUNTS):
    #                     periodic     owed x contractual_rate / 100 / periods_per_year (Frequency#periodic_rate,
    #                                  the same convention as Amortization)
    #                     actual_365   owed x rate / 100 x actual days since the previous payment / 365
    #                     actual_360   owed x rate / 100 x actual days / 360
    #                     thirty_360   owed x rate / 100 x 30/360 days (US NASD) / 360
    #                   rounded to cents; a stated rate of 0 is a real 0, not a guess. The actual-day conventions
    #                   need the period start (the previous payment, else the origination date): without it the
    #                   interest is :incomplete, never estimated from a guessed date.
    #   :principal_only an extra / early payment the person marked as principal only (no interest is due on it)
    #   :incomplete     the terms have no contractual rate (or no frequency / period start): no interest is
    #                   computed, status :incomplete with missing [:interest]; the caller must ask. Never 0 silently.
    # Fees and escrow are only what the person (or the loan's repayment rule) states (blank = none on this payment;
    # LoanTerms#fees is the one-off origination cost, not a per-payment fee). Escrow (taxes / insurance held by the
    # servicer) is never principal.
    #
    # payment_type:
    #   "regular"         everything above interest + fees + escrow goes to principal, so an extra amount reduces the
    #                     balance (`extra_principal` = payment above the scheduled payment, informational).
    #   "principal_only"  an additional / early repayment: interest 0 (unless stated), all of it (less stated fees)
    #                     reduces the balance.
    #   "partial"         a payment below what was due: applied interest first, then fees, then escrow, then principal
    #                     (the usual servicer order); what stays unpaid is reported in `unpaid` (interest / fees /
    #                     escrow), never capitalised into the balance by the engine and never invented.
    # Refusals:
    #   :nothing_owed              owed balance <= 0
    #   :parts_exceed_payment      interest + fees + escrow > payment on a regular payment (mark it "partial")
    #   :payment_exceeds_balance   principal would exceed the owed balance (overpayment); the person must enter
    #                              the payoff amount (owed + interest) instead
    #   :negative_amount / :invalid_number / :unknown_frequency / :unknown_day_count / :unknown_payment_type /
    #   :period_start_after_payment
    class RepaymentSplit
      DAY_COUNTS = %w[periodic actual_365 actual_360 thirty_360].freeze
      PAYMENT_TYPES = %w[regular principal_only partial].freeze
      DENOMINATOR = {"actual_365" => 365, "actual_360" => 360, "thirty_360" => 360}.freeze

      Split = Data.define(:on, :payment, :principal, :interest, :fees, :escrow, :extra_principal, :owed_before, :owed_after, :basis,
        :final_payment, :payment_type, :day_count, :days, :unpaid) do
        def partial? = unpaid.values.any?(&:positive?)
      end

      # terms: a Finance::LoanTerms (or anything answering contractual_rate / payment_frequency / scheduled_payment),
      # or nil. owed: positive outstanding principal before this payment. period_start: the previous payment date (or
      # the origination date) for the actual-day conventions.
      #
      # servicing: a LoanServicing::Profile with effective-dated rate periods (or nil). With periods, the interest of a
      # period that spans a rate change is computed piecewise: each rate applies to the days it was in force
      # (periodic convention: the period's interest prorated by days). A date no period covers is unknown.
      def self.call(terms:, owed:, payment:, on: nil, interest: nil, fees: nil, escrow: nil, payment_type: "regular", day_count: nil,
        period_start: nil, servicing: nil)
        payment_type = (payment_type.presence || "regular").to_s
        day_count = (day_count.presence || "periodic").to_s
        return Result.unsupported(:unknown_payment_type) unless PAYMENT_TYPES.include?(payment_type)
        return Result.unsupported(:unknown_day_count) unless DAY_COUNTS.include?(day_count)
        payment = Decimals.parse(payment)
        owed = Decimals.parse(owed)
        stated_interest = Decimals.parse(interest)
        fees = Decimals.parse(fees) || Decimals.zero
        escrow = Decimals.parse(escrow) || Decimals.zero
        missing = Decimals.missing(payment: payment, owed: owed)
        return Result.incomplete(missing) if missing.any?
        return Result.unsupported(:negative_amount) if [payment, fees, escrow, stated_interest].compact.any?(&:negative?)
        return Result.unsupported(:non_positive_payment) unless payment.positive?
        return Result.unsupported(:nothing_owed) unless owed.positive?

        basis, interest_amount, days = if payment_type == "principal_only"
          stated_interest ? [:stated, stated_interest, nil] : [:principal_only, Decimals.zero, nil]
        else
          interest_for(terms, owed, stated_interest, day_count, period_start, on, servicing)
        end
        return Result.unsupported(basis) if %i[unknown_frequency period_start_after_payment].include?(basis)
        if basis == :incomplete
          partial = Split.new(on: on, payment: payment, principal: nil, interest: nil, fees: fees, escrow: escrow, extra_principal: nil,
            owed_before: owed, owed_after: nil, basis: :incomplete, final_payment: false, payment_type: payment_type, day_count: day_count,
            days: days, unpaid: {})
          return Result.new(status: :incomplete, value: partial, missing: [:interest], reason: nil)
        end

        unpaid = {interest: Decimals.zero, fees: Decimals.zero, escrow: Decimals.zero}
        due = {interest: interest_amount, fees: fees, escrow: escrow}
        if payment_type == "partial" && interest_amount + fees + escrow > payment
          left = payment
          applied = due.to_h do |part, amount|
            take = [amount, left].min
            left -= take
            unpaid[part] = amount - take
            [part, take]
          end
          interest_amount, fees, escrow = applied.values_at(:interest, :fees, :escrow)
        end

        principal = payment - interest_amount - fees - escrow
        return Result.unsupported(:parts_exceed_payment) if principal.negative?
        return Result.unsupported(:payment_exceeds_balance) if principal > owed

        scheduled = Decimals.parse(terms&.scheduled_payment)
        extra = if payment_type == "principal_only" then principal
        elsif scheduled&.positive? && payment > scheduled + escrow then payment - scheduled - escrow
        else Decimals.zero
        end
        extra = [extra, principal].min
        Result.ok(Split.new(on: on, payment: payment, principal: principal, interest: interest_amount, fees: fees, escrow: escrow,
          extra_principal: extra, owed_before: owed, owed_after: owed - principal, basis: basis, final_payment: principal == owed,
          payment_type: payment_type, day_count: day_count, days: days, unpaid: unpaid))
      rescue Decimals::InvalidNumber
        Result.unsupported(:invalid_number)
      end

      # The interest of one payment on `owed` from the terms alone: ok(BigDecimal) / incomplete([:interest]) when the
      # terms lack a rate, frequency or period start / unsupported. Used to pre-fill a form; never a fallback for 0.
      def self.estimated_interest(terms:, owed:, day_count: nil, period_start: nil, on: nil, servicing: nil)
        day_count = (day_count.presence || "periodic").to_s
        return Result.unsupported(:unknown_day_count) unless DAY_COUNTS.include?(day_count)
        owed = Decimals.parse(owed)
        return Result.incomplete([:owed]) if owed.nil?
        return Result.unsupported(:nothing_owed) unless owed.positive?
        basis, amount, = interest_for(terms, owed, nil, day_count, period_start, on, servicing)
        case basis
        when :schedule then Result.ok(amount)
        when :incomplete then Result.incomplete([:interest])
        else Result.unsupported(basis)
        end
      rescue Decimals::InvalidNumber
        Result.unsupported(:invalid_number)
      end

      # 30/360 day count (US / NASD): day 31 becomes 30; an end day of 31 stays 31 only if the start day is < 30.
      def self.days_30_360(from, to)
        d1 = [from.day, 30].min
        d2 = if to.day == 31 && d1 < 30
          31
        else
          [to.day, (d1 == 30) ? 30 : 31].min
        end
        360 * (to.year - from.year) + 30 * (to.month - from.month) + (d2 - d1)
      end

      # [basis, interest, days] -- basis :stated / :schedule / :incomplete / :unknown_frequency / :period_start_after_payment.
      def self.interest_for(terms, owed, stated, day_count, period_start, on, servicing = nil)
        return [:stated, stated, nil] if stated
        fallback = Decimals.parse(terms&.contractual_rate)
        dated = servicing.respond_to?(:periods) && servicing.periods.any?
        return [:incomplete, nil, nil] if fallback.nil? && !dated
        frequency = nil
        if day_count == "periodic"
          frequency_key = terms&.payment_frequency
          return [:incomplete, nil, nil] if frequency_key.blank?
          frequency = Frequency.fetch(frequency_key)
          return [:unknown_frequency, nil, nil] unless frequency
        end
        has_period = period_start.is_a?(Date) && on.is_a?(Date)
        return [:period_start_after_payment, nil, nil] if has_period && period_start > on

        if day_count == "periodic"
          unless dated && has_period && period_start < on
            rate = if dated
              servicing.rate_on(on.is_a?(Date) ? on : Date.current, fallback: fallback)
            else
              fallback
            end
            return [:incomplete, nil, nil] if rate.nil?
            return [:schedule, Decimals.cents(owed * frequency.periodic_rate(rate)), nil]
          end
          segments = servicing.segments(period_start, on, fallback: fallback)
          return [:incomplete, nil, nil] if segments.any? { |_a, _b, rate| rate.nil? }
          total = BigDecimal((on - period_start).to_i)
          sum = segments.sum(BigDecimal(0)) { |a, b, rate| owed * frequency.periodic_rate(rate) * BigDecimal((b - a).to_i) / total }
          return [:schedule, Decimals.cents(sum), (on - period_start).to_i]
        end

        return [:incomplete, nil, nil] unless has_period
        segments = dated ? servicing.segments(period_start, on, fallback: fallback) : [[period_start, on, fallback]]
        return [:incomplete, nil, nil] if segments.any? { |_a, _b, rate| rate.nil? }
        denominator = BigDecimal(DENOMINATOR.fetch(day_count))
        days_of = ->(a, b) { (day_count == "thirty_360") ? days_30_360(a, b) : (b - a).to_i }
        sum = segments.sum(BigDecimal(0)) { |a, b, rate| owed * Decimals.div(rate, BigDecimal(100)) * BigDecimal(days_of.call(a, b)) / denominator }
        [:schedule, Decimals.cents(sum), days_of.call(period_start, on)]
      end
      private_class_method :interest_for
    end
  end
end
