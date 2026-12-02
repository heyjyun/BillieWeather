module Finance
  module Financing
    # Refinance: keep the current loan vs replace it with a new one.
    #
    # Conventions:
    # - The proposed loan's principal equals the current balance (no cash-out); closing_costs and
    #   fees are one-time costs paid at closing, not rolled into the loan. Both are "upfront costs".
    # - Both loans use the current loan's frequency and the same first_payment_on. The current loan
    #   uses current[:payment] when given (with remaining_periods as the cap), else the level payment.
    # - total remaining cost = everything still to be paid (Amortization total_paid) + upfront costs.
    # - payment_difference = current payment - proposed payment (positive = lower new payment).
    # - lifetime_savings = current total - proposed total (negative = refinancing costs more).
    # - break_even_periods = ceil(upfront costs / payment_difference); nil when the per-period
    #   saving is <= 0; 0 when there are no upfront costs and the saving is positive.
    class Refinance
      Comparison = Data.define(:current_payment, :proposed_payment, :payment_difference, :current_total_cost,
                               :proposed_total_cost, :upfront_costs, :lifetime_savings, :break_even_periods,
                               :current_interest, :proposed_interest, :frequency)

      def self.compare(current:, proposed:, first_payment_on:)
        current = (current || {}).to_h
        proposed = (proposed || {}).to_h
        missing = Decimals.missing(balance: current[:balance], annual_rate: current[:annual_rate],
                                   remaining_periods: current[:remaining_periods], frequency: current[:frequency])
                    .map { |key| :"current_#{key}" }
        missing += Decimals.missing(annual_rate: proposed[:annual_rate], periods: proposed[:periods]).map { |key| :"proposed_#{key}" }
        missing << :first_payment_on if first_payment_on.nil?
        return Result.incomplete(missing) if missing.any?

        upfront = (Decimals.parse(proposed[:closing_costs]) || Decimals.zero) + (Decimals.parse(proposed[:fees]) || Decimals.zero)
        return Result.unsupported(:negative_costs) if upfront.negative?

        current_schedule = Amortization.schedule(principal: current[:balance], annual_rate: current[:annual_rate],
                                                 periods: current[:remaining_periods], payment: current[:payment],
                                                 frequency: current[:frequency], first_payment_on:)
        return current_schedule unless current_schedule.ok?

        proposed_schedule = Amortization.schedule(principal: current[:balance], annual_rate: proposed[:annual_rate],
                                                  periods: proposed[:periods], frequency: current[:frequency],
                                                  first_payment_on:)
        return proposed_schedule unless proposed_schedule.ok?

        now = current_schedule.value
        new_loan = proposed_schedule.value
        difference = now.scheduled_payment - new_loan.scheduled_payment
        current_total = now.totals.total_paid
        proposed_total = new_loan.totals.total_paid + upfront
        Result.ok(Comparison.new(
          current_payment: now.scheduled_payment, proposed_payment: new_loan.scheduled_payment,
          payment_difference: difference, current_total_cost: current_total, proposed_total_cost: proposed_total,
          upfront_costs: upfront, lifetime_savings: current_total - proposed_total,
          break_even_periods: difference.positive? ? (upfront / difference).ceil.to_i : nil,
          current_interest: now.totals.total_interest, proposed_interest: new_loan.totals.total_interest,
          frequency: now.frequency
        ))
      rescue Decimals::InvalidNumber, ArgumentError, TypeError
        Result.unsupported(:invalid_number)
      end
    end
  end
end
