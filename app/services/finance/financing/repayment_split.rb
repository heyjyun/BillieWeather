module Finance
  module Financing
    # Splits one actual loan repayment into principal, interest, fees and escrow (pure, BigDecimal, no I/O).
    #
    #   principal = payment - interest - fees - escrow      (never more than the owed balance)
    #
    # Interest, by `basis`:
    #   :stated     the person typed the interest (e.g. from the lender's statement) -> used as is
    #   :schedule   estimated from the loan terms: cents(owed x contractual_rate / 100 / periods_per_year),
    #               the same periodic-rate convention as Amortization (Frequency#periodic_rate); a stated
    #               rate of 0 is a real 0, not a guess
    #   :incomplete the terms have no contractual rate (or no payment frequency): no interest is computed,
    #               status :incomplete with missing [:interest]; the caller must ask for it. Never 0 silently.
    # Fees and escrow are only what the person states (blank = none on this payment; LoanTerms#fees is the
    # one-off origination cost, not a per-payment fee). Escrow (taxes / insurance held by the servicer) is
    # never principal.
    #
    # Everything above the interest + fees + escrow goes to principal, so an extra payment reduces the
    # balance (`extra_principal` = payment above the scheduled payment, informational). Refusals:
    #   :nothing_owed              owed balance <= 0
    #   :parts_exceed_payment      interest + fees + escrow > payment (a payment below the interest due would
    #                              capitalise interest; the engine does not model that, so the person must state
    #                              what the lender actually applied)
    #   :payment_exceeds_balance   principal would exceed the owed balance (overpayment); the person must enter
    #                              the payoff amount (owed + interest) instead
    #   :negative_amount / :invalid_number / :unknown_frequency
    class RepaymentSplit
      Split = Data.define(:on, :payment, :principal, :interest, :fees, :escrow, :extra_principal, :owed_before, :owed_after, :basis, :final_payment)

      # terms: a Finance::LoanTerms (or anything answering contractual_rate / payment_frequency /
      # scheduled_payment), or nil. owed: positive outstanding principal before this payment.
      def self.call(terms:, owed:, payment:, on: nil, interest: nil, fees: nil, escrow: nil)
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

        basis, interest_amount = interest_for(terms, owed, stated_interest)
        return Result.unsupported(:unknown_frequency) if basis == :unknown_frequency
        if basis == :incomplete
          partial = Split.new(on: on, payment: payment, principal: nil, interest: nil, fees: fees, escrow: escrow, extra_principal: nil,
            owed_before: owed, owed_after: nil, basis: :incomplete, final_payment: false)
          return Result.new(status: :incomplete, value: partial, missing: [:interest], reason: nil)
        end

        principal = payment - interest_amount - fees - escrow
        return Result.unsupported(:parts_exceed_payment) if principal.negative?
        return Result.unsupported(:payment_exceeds_balance) if principal > owed

        scheduled = Decimals.parse(terms&.scheduled_payment)
        extra = (scheduled&.positive? && payment > scheduled + escrow) ? payment - scheduled - escrow : Decimals.zero
        extra = [extra, principal].min
        Result.ok(Split.new(on: on, payment: payment, principal: principal, interest: interest_amount, fees: fees, escrow: escrow,
          extra_principal: extra, owed_before: owed, owed_after: owed - principal, basis: basis, final_payment: principal == owed))
      rescue Decimals::InvalidNumber
        Result.unsupported(:invalid_number)
      end

      # The interest of one scheduled period on `owed` from the terms alone: ok(BigDecimal) / incomplete([:interest])
      # when the terms lack a rate or frequency / unsupported. Used to pre-fill a form; never a fallback for 0.
      def self.estimated_interest(terms:, owed:)
        owed = Decimals.parse(owed)
        return Result.incomplete([:owed]) if owed.nil?
        return Result.unsupported(:nothing_owed) unless owed.positive?
        basis, amount = interest_for(terms, owed, nil)
        case basis
        when :schedule then Result.ok(amount)
        when :incomplete then Result.incomplete([:interest])
        else Result.unsupported(basis)
        end
      rescue Decimals::InvalidNumber
        Result.unsupported(:invalid_number)
      end

      # [basis, interest] -- basis :stated / :schedule / :incomplete / :unknown_frequency.
      def self.interest_for(terms, owed, stated)
        return [:stated, stated] if stated
        rate = Decimals.parse(terms&.contractual_rate)
        frequency_key = terms&.payment_frequency
        return [:incomplete, nil] if rate.nil? || frequency_key.blank?
        frequency = Frequency.fetch(frequency_key)
        return [:unknown_frequency, nil] unless frequency
        [:schedule, Decimals.cents(owed * frequency.periodic_rate(rate))]
      end
      private_class_method :interest_for
    end
  end
end
